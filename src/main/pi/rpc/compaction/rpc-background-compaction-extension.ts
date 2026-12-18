import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import type { AgentCliVersionCheck } from '../../../agent-launch/preflight/agent-cli-version-probe'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { PI_BACKGROUND_WORK_DIR_ENV } from '../background-work/rpc-background-work-bridge-source'
import { writePiExtensionFile } from '../launch/pi-extension-file'
import { piSessionlessToolLimit } from '../launch/rpc-launch'

export const PI_BACKGROUND_COMPACTION_EXTENSION_FILE = 'topo-background-compaction.ts'
export const PI_PREPARED_COMPACTION_FILENAME = 'prepared-compaction.json'

export function getPiBackgroundCompactionExtensionSource(): string {
  return [
    `const DIR_ENV = ${JSON.stringify(PI_BACKGROUND_WORK_DIR_ENV)}`,
    `const PREPARED_FILE = ${JSON.stringify(PI_PREPARED_COMPACTION_FILENAME)}`,
    'function sameFilePath(a, b, path) {',
    '  if (typeof a !== "string" || typeof b !== "string" || !a || !b) return false',
    '  const left = path.resolve(a), right = path.resolve(b)',
    '  return process.platform === "win32" ? left.toLowerCase() === right.toLowerCase() : left === right',
    '}',
    'export default function (pi) {',
    '  const dir = process.env[DIR_ENV]',
    '  if (!dir) return',
    '  const fs = require("fs"), path = require("path")',
    '  const prepPath = path.join(dir, PREPARED_FILE)',
    '  const clearPrepared = () => { try { fs.rmSync(prepPath, { force: true }) } catch {} }',
    '  pi.on("session_before_compact", (event, ctx) => {',
    '    let raw',
    '    try { raw = fs.readFileSync(prepPath, "utf8") } catch { return }',
    '    let prep',
    '    try { prep = JSON.parse(raw) } catch { clearPrepared(); return }',
    '    if (!prep || typeof prep !== "object") { clearPrepared(); return }',
    '    if (!sameFilePath(prep.sessionFile, ctx.sessionManager.getSessionFile(), path)) return',
    '    clearPrepared()',
    '    if (typeof event.customInstructions === "string" && event.customInstructions.trim()) return',
    '    if (typeof prep.summary !== "string" || !prep.summary.trim()) return',
    '    if (typeof prep.firstKeptEntryId !== "string" || !prep.firstKeptEntryId) return',
    '    if (typeof prep.branchLeafId !== "string" || !prep.branchLeafId) return',
    '    if (!ctx.model || prep.modelProvider !== ctx.model.provider || prep.modelId !== ctx.model.id) return',
    '    const entries = Array.isArray(event.branchEntries) ? event.branchEntries : []',
    '    const keptIdx = entries.findIndex((e) => e && e.id === prep.firstKeptEntryId)',
    '    const leafIdx = entries.findIndex((e) => e && e.id === prep.branchLeafId)',
    '    if (keptIdx < 0 || leafIdx < keptIdx) return',
    '    for (let i = leafIdx + 1; i < entries.length; i++) {',
    '      const kind = entries[i] && entries[i].type',
    '      if (kind === "compaction" || kind === "context_edit") return',
    '    }',
    '    const contextWindow = ctx.model.contextWindow || 0',
    '    const reserveTokens = typeof event.preparation?.settings?.reserveTokens === "number" ? event.preparation.settings.reserveTokens : 16384',
    '    const keepRecent = typeof event.preparation?.settings?.keepRecentTokens === "number" ? event.preparation.settings.keepRecentTokens : 20000',
    '    const tokensNow = typeof event.preparation?.tokensBefore === "number" && event.preparation.tokensBefore > 0 ? event.preparation.tokensBefore : 0',
    '    const prepTokens = typeof prep.tokensBefore === "number" ? prep.tokensBefore : 0',
    '    if (contextWindow > 0 && contextWindow > reserveTokens) {',
    '      if (tokensNow <= 0 && prepTokens > 0) return',
    '      const growth = Math.max(0, tokensNow - prepTokens)',
    '      const baseAfter = typeof prep.estimatedTokensAfter === "number" && prep.estimatedTokensAfter > 0 ? prep.estimatedTokensAfter : keepRecent + Math.ceil(prep.summary.length / 4)',
    '      const estimatedAfter = growth + baseAfter',
    '      if (estimatedAfter >= Math.floor((contextWindow - reserveTokens) * 0.75)) return',
    '    }',
    '    const tokensBefore = tokensNow > 0 ? tokensNow : prepTokens',
    '    const compaction = { summary: prep.summary, firstKeptEntryId: prep.firstKeptEntryId, tokensBefore }',
    '    if (prep.usage && typeof prep.usage === "object") compaction.usage = prep.usage',
    '    if (prep.details !== undefined) compaction.details = prep.details',
    '    return { compaction }',
    '  })',
    '  pi.on("session_shutdown", clearPrepared)',
    '}',
    ''
  ].join('\n')
}

/** Write the Pi background-compaction hook once per content change; null skips the hook without blocking launch. */
export async function ensurePiBackgroundCompactionExtension(
  onFailed: (error: unknown) => void,
  directory?: string
): Promise<string | null> {
  try {
    const dir = directory ?? join(getAppEnvironment().getPath('userData'), 'pi-native-chat')
    return await writePiExtensionFile(
      dir,
      PI_BACKGROUND_COMPACTION_EXTENSION_FILE,
      getPiBackgroundCompactionExtensionSource()
    )
  } catch (error) {
    onFailed(error)
    return null
  }
}

export async function piBackgroundCompactionLaunchFields(input: {
  tools: unknown
  hasBackgroundWork: boolean
  launchVersion: AgentCliVersionCheck
  prefixArgs: readonly string[]
  logger?: StructuredAgentSessionLogger
}): Promise<{ backgroundCompactionExtension?: string; supportsLimitedTools?: true }> {
  const extension =
    !input.tools && input.hasBackgroundWork
      ? await ensurePiBackgroundCompactionExtension((error) =>
          input.logger?.warn('Pi chat starts without its background-compaction hook', {
            scope: 'pi-background-compaction',
            error
          })
        )
      : null
  return {
    ...(extension ? { backgroundCompactionExtension: extension } : {}),
    ...(piSessionlessToolLimit(input.launchVersion, input.prefixArgs) === 'none'
      ? { supportsLimitedTools: true as const }
      : {})
  }
}
