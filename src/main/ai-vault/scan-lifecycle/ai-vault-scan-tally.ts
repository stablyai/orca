import {
  AI_VAULT_AGENTS,
  isBuiltInAiVaultAgent,
  type AiVaultAgent
} from '#shared/ai-vault/contracts/ai-vault-types'
import type { AiVaultScanWork } from '#shared/ai-vault/scanning/ai-vault-scan-progress'
import { AiVaultScanWorkload } from './ai-vault-scan-workload'
import { sessionFileExecutionNamespace } from '#shared/ai-vault/scanning/ai-vault-scope-cwd-match'

// Bucket agents still record discovered files during selectCwdBucketFiles after startReading().
const BUCKET_DISCOVERY_AGENTS: ReadonlySet<AiVaultAgent> = new Set(['claude', 'pi', 'codebuddy'])

type AgentTally = {
  files: Set<string>
  fileCount: number
  databases: number
  openSources: number
}

export class AiVaultScanTally {
  private readonly agents = new Map<AiVaultAgent, AgentTally>()
  private stage: AiVaultScanWork['stage'] = 'finding'
  private contentBytesRead = 0
  readonly workload = new AiVaultScanWorkload()

  openSource(agent: AiVaultAgent): () => void {
    const tally = this.agent(agent)
    tally.openSources++
    let open = true
    return () => {
      if (open) {
        open = false
        tally.openSources--
      }
    }
  }

  addFile(agent: AiVaultAgent, file: { path: string; dev?: number; ino?: number }): void {
    // Inodes identify hardlinks only within one execution namespace; WSL distros can reuse them.
    const identity =
      typeof file.dev === 'number' &&
      typeof file.ino === 'number' &&
      Number.isSafeInteger(file.dev) &&
      Number.isSafeInteger(file.ino) &&
      !(file.dev === 0 && file.ino === 0)
        ? `${sessionFileExecutionNamespace(file.path)}:${file.dev}:${file.ino}`
        : file.path
    const tally = this.agent(agent)
    const before = tally.files.size
    tally.files.add(identity)
    if (tally.files.size > before) {
      tally.fileCount++
    }
  }

  addDatabases(agent: AiVaultAgent, count: number): void {
    this.agent(agent).databases += count
  }

  startReading(): void {
    this.stage = 'reading'
    // Discovery is done for walked agents; release their per-file identity sets before parsing starts.
    for (const [agent, tally] of this.agents) {
      if (!BUCKET_DISCOVERY_AGENTS.has(agent)) {
        tally.files.clear()
      }
    }
  }

  noteContentRead(bytes: number): void {
    this.contentBytesRead += bytes
  }

  snapshot(): AiVaultScanWork {
    const agents: AiVaultScanWork['agents'] = []
    for (const agent of AI_VAULT_AGENTS) {
      if (this.workload.has(agent)) {
        this.agent(agent)
      }
    }
    for (const [agent, tally] of this.agents) {
      if (
        tally.fileCount > 0 ||
        tally.databases > 0 ||
        tally.openSources > 0 ||
        this.workload.has(agent)
      ) {
        agents.push({
          agent,
          files: tally.fileCount,
          databases: tally.databases,
          walking: tally.openSources > 0,
          ...(this.stage === 'reading' ? { read: this.workload.snapshot(agent) } : {})
        })
      }
    }
    // Fixed provider order prevents rows jumping as discovery finishes; custom ACP agents sort alphabetically after built-ins.
    agents.sort((a, b) => {
      const leftIndex = isBuiltInAiVaultAgent(a.agent) ? AI_VAULT_AGENTS.indexOf(a.agent) : -1
      const rightIndex = isBuiltInAiVaultAgent(b.agent) ? AI_VAULT_AGENTS.indexOf(b.agent) : -1
      if (leftIndex >= 0 && rightIndex >= 0) {
        return leftIndex - rightIndex
      }
      if (leftIndex >= 0) {
        return -1
      }
      if (rightIndex >= 0) {
        return 1
      }
      return a.agent.localeCompare(b.agent)
    })
    return {
      stage: this.stage,
      agents,
      read: this.stage === 'reading' ? this.workload.total() : { done: 0, total: 0 },
      contentBytesRead: this.contentBytesRead
    }
  }

  private agent(agent: AiVaultAgent): AgentTally {
    let tally = this.agents.get(agent)
    if (!tally) {
      tally = { files: new Set(), fileCount: 0, databases: 0, openSources: 0 }
      this.agents.set(agent, tally)
    }
    return tally
  }
}
