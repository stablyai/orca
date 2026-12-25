import { randomUUID } from 'node:crypto'
import type { Server } from 'node:http'
import { isMatchingAgentHookToken } from '#shared/agent-hook-listener/transport/agent-hook-token-check'

/** The open listener and whether status hooks are on. Work that waits takes a fence first, and drops
 *  what it found when hooks were turned off or the server restarted meanwhile. */
export class HookServerRun {
  private server: Server | null = null
  private port = 0
  private token = ''
  // Detect cross-talk between dev and packaged hook endpoints.
  private hookEnv = 'production'
  private hooksEnabled = true
  private hooksGeneration = 0

  get isOpen(): boolean {
    return this.server !== null
  }

  get isListening(): boolean {
    return this.server?.listening === true
  }

  get env(): string {
    return this.hookEnv
  }

  get statusHooksEnabled(): boolean {
    return this.hooksEnabled
  }

  get transport(): { port: number; token: string; env: string } {
    return { port: this.port, token: this.token, env: this.hookEnv }
  }

  /** Counts the switches of status hooks. */
  get generation(): number {
    return this.hooksGeneration
  }

  /** Changes with the server's token and with each switch of status hooks. */
  get key(): string {
    return `${this.hooksGeneration}:${this.token}`
  }

  /** Answers false once the server restarted or status hooks were switched, even back on. */
  sameRun(): () => boolean {
    const key = this.key
    return () => this.key === key
  }

  /** As `sameRun`, and false while status hooks are off. */
  fence(): () => boolean {
    const sameRun = this.sameRun()
    return () => this.hooksEnabled && sameRun()
  }

  /** As `fence`, but for work that outlives a server restart. */
  hooksFence(): () => boolean {
    const generation = this.hooksGeneration
    return () => this.hooksEnabled && this.hooksGeneration === generation
  }

  /** The status hooks of a server about to open, which had none before to supersede. */
  configure(env: string | undefined, statusHooksEnabled: boolean): void {
    this.hooksEnabled = statusHooksEnabled
    this.hookEnv = env || this.hookEnv
  }

  issueToken(): void {
    this.token = randomUUID()
  }

  acceptsToken(header: Parameters<typeof isMatchingAgentHookToken>[0]): boolean {
    return isMatchingAgentHookToken(header, this.token)
  }

  open(server: Server): void {
    this.server = server
  }

  takePort(address: ReturnType<Server['address']>): void {
    if (address && typeof address === 'object') {
      this.port = address.port
    }
  }

  close(): void {
    this.server?.close()
    this.server = null
    this.port = 0
    this.token = ''
  }

  /** Ends every fence taken so far; the switch of status hooks itself follows. */
  supersede(): void {
    this.hooksGeneration += 1
  }

  switchStatusHooks(enabled: boolean): void {
    this.hooksEnabled = enabled
  }

  resetEnv(): void {
    this.hookEnv = 'production'
  }
}
