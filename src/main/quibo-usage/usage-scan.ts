// Reads local Claude Code and Codex transcripts with Orca's usage parsers and prices.
import { createReadStream } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { createInterface } from 'node:readline'
import { estimateCostUsd, longContextTurnTokens } from '../claude-usage/claude-model-pricing'
import { parseClaudeUsageFile } from '../claude-usage/transcript-record-parser'
import { estimateCostUsd as estimateCodexCostUsd } from '../codex-usage/codex-usage-cost-estimate'
import {
  parseCodexUsageRecord,
  type CodexUsageParseContext
} from '../codex-usage/codex-usage-record-parser'
import type { UsageEntry } from './usage-rollup'

export * from './usage-budget'
export * from './usage-rollup'

export type UsageAccount = { name: string; agent: 'claude' | 'codex'; dir: string }

/** The default homes plus `name=folder` lines, one extra account home per line. */
export function usageAccounts(extra = '', env = process.env): UsageAccount[] {
  const claudeHome = env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  const codexHome = env.CODEX_HOME || join(homedir(), '.codex')
  const accounts: UsageAccount[] = [
    { name: 'Claude (default)', agent: 'claude', dir: join(claudeHome, 'projects') },
    { name: 'Codex (default)', agent: 'codex', dir: join(codexHome, 'sessions') }
  ]
  for (const line of extra.split('\n')) {
    const split = line.indexOf('=')
    const name = line.slice(0, split).trim()
    const home = line.slice(split + 1).trim()
    if (split === -1 || !name || !home) {
      continue
    }
    const folder = home.replace(/^~(?=$|[\\/])/, homedir())
    accounts.push(
      { name, agent: 'claude', dir: join(folder, 'projects') },
      { name, agent: 'codex', dir: join(folder, 'sessions') }
    )
  }
  return accounts
}

async function claudeEntries(file: string, account: string): Promise<UsageEntry[]> {
  const turns = await parseClaudeUsageFile(file)
  return turns.map((turn) => ({
    timestamp: turn.timestamp,
    account,
    model: turn.model,
    cwd: turn.cwd,
    gitBranch: turn.gitBranch,
    input: turn.inputTokens,
    output: turn.outputTokens,
    cached: turn.cacheReadTokens + turn.cacheWriteTokens,
    costUsd: estimateCostUsd(turn.model, {
      ...turn,
      longContext: longContextTurnTokens(turn.model, turn)
    })
  }))
}

async function codexEntries(file: string, account: string): Promise<UsageEntry[]> {
  const context: CodexUsageParseContext = {
    sessionId: basename(file, '.jsonl'),
    sessionCwd: null,
    currentCwd: null,
    currentModel: null,
    previousTotals: null,
    totalOnlyBaselinePending: false
  }
  const entries: UsageEntry[] = []
  const lines = createInterface({ input: createReadStream(file, 'utf-8'), crlfDelay: Infinity })
  for await (const line of lines) {
    const event = parseCodexUsageRecord(line, context)
    if (event) {
      // Codex counts cached tokens inside input.
      const cached = Math.min(event.cachedInputTokens, event.inputTokens)
      entries.push({
        timestamp: event.timestamp,
        account,
        model: event.model,
        cwd: event.cwd,
        gitBranch: null,
        input: event.inputTokens - cached,
        output: event.outputTokens,
        cached,
        costUsd: estimateCodexCostUsd(event.model, event)
      })
    }
  }
  return entries
}

async function transcripts(dir: string): Promise<string[]> {
  const found = await readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    found.map((entry) => {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) {
        return transcripts(path)
      }
      return Promise.resolve(entry.isFile() && entry.name.endsWith('.jsonl') ? [path] : [])
    })
  )
  return nested.flat()
}

/** Re-parses only the transcripts that changed since the last scan. */
export function createUsageScanner() {
  const cache = new Map<string, { stamp: string; entries: UsageEntry[] }>()
  return async function scan(accounts: UsageAccount[], since: number) {
    const entries: UsageEntry[] = []
    const seen = new Set<string>()
    let failed = 0
    for (const account of accounts) {
      for (const file of await transcripts(account.dir)) {
        try {
          const info = await stat(file)
          if (info.mtimeMs < since) {
            continue
          }
          const stamp = `${account.name}:${info.mtimeMs}:${info.size}`
          let cached = cache.get(file)
          if (cached?.stamp !== stamp) {
            const read = account.agent === 'claude' ? claudeEntries : codexEntries
            cached = { stamp, entries: await read(file, account.name) }
            cache.set(file, cached)
          }
          for (const entry of cached.entries) {
            // Resumed and forked sessions copy earlier records into a new file.
            const key = `${entry.timestamp}:${entry.model}:${entry.input}:${entry.output}:${entry.cached}`
            if (!seen.has(key) && Date.parse(entry.timestamp) >= since) {
              seen.add(key)
              entries.push(entry)
            }
          }
        } catch {
          failed += 1
        }
      }
    }
    return { entries, failed }
  }
}
