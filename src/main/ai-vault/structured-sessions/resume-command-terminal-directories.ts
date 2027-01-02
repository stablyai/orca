import { forEachWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { isRuntimePathAbsolute } from '#shared/file-access/cross-platform-path'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { cwdScopeKeys, lexicalCwdScopeKeys, LOCAL_PATH_FLAVOR } from './resume-command-cwd-keys'

export type ChatDirectory = { provider: StructuredAgentId; cwd: string }

/** The directories a resume command may start in, as each agent would tell them apart. */
export class TerminalDirectories {
  private readonly keysByDirectory = new Map<string, Promise<Set<string>>>()
  private readonly terminalKeys = new Map<StructuredAgentId, Set<string>>()

  async read(
    providers: ReadonlySet<StructuredAgentId>,
    terminalCwds: ReadonlySet<string>
  ): Promise<void> {
    await Promise.all(
      [...providers].map(async (provider) => {
        const sets = await Promise.all(
          [...terminalCwds].map((cwd) => this.keysOf({ provider, cwd }))
        )
        this.terminalKeys.set(provider, new Set(sets.flatMap((keys) => [...keys])))
      })
    )
  }

  /** Whether the path alone shows the same directory, or can't be compared and so counts as it. */
  matchesByPath({ provider, cwd }: ChatDirectory): boolean {
    return (
      !isRuntimePathAbsolute(cwd, LOCAL_PATH_FLAVOR) ||
      this.overlapsTerminal(provider, lexicalCwdScopeKeys(provider, cwd))
    )
  }

  /** Like matchesByPath, also through links on disk. */
  async matches(chat: ChatDirectory): Promise<boolean> {
    return this.matchesByPath(chat) || this.overlapsTerminal(chat.provider, await this.keysOf(chat))
  }

  isRead(chat: ChatDirectory): boolean {
    return this.keysByDirectory.has(directoryId(chat))
  }

  async readAhead(chats: readonly ChatDirectory[], concurrency: number): Promise<void> {
    const distinct = new Map(chats.map((chat) => [directoryId(chat), chat]))
    await forEachWithConcurrency([...distinct.values()], concurrency, async (chat) => {
      await this.keysOf(chat)
    })
  }

  private keysOf(chat: ChatDirectory): Promise<Set<string>> {
    const id = directoryId(chat)
    let keys = this.keysByDirectory.get(id)
    if (!keys) {
      keys = cwdScopeKeys(chat.provider, chat.cwd)
      this.keysByDirectory.set(id, keys)
    }
    return keys
  }

  private overlapsTerminal(provider: StructuredAgentId, keys: ReadonlySet<string>): boolean {
    const terminalKeys = this.terminalKeys.get(provider)!
    return [...keys].some((key) => terminalKeys.has(key))
  }
}

const directoryId = ({ provider, cwd }: ChatDirectory): string => `${provider}\0${cwd}`
