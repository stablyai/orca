import { createHash } from 'node:crypto'
import { join } from 'node:path'
import type { JavaEvent, JavaRequest, JavaResult } from '../../shared/java-lsp'
import { isAuthorizedJavaFile } from './authorized-file'
import { javaLaunch } from './runtime'
import { JavaSession } from './session'

export class JavaOwner {
  private active?: JavaSession
  private preparing = Promise.resolve()
  private closing = Promise.resolve()
  private generation = 0
  private idle?: ReturnType<typeof setTimeout>
  private pending = 0

  constructor(
    private root: string,
    private readonly index: string,
    private readonly emit: (event: JavaEvent) => void,
    private readonly idleMs = 5 * 60 * 1000
  ) {}

  async select(root: string): Promise<void> {
    clearTimeout(this.idle)
    this.generation++
    this.root = root
    this.pending = 0
    await this.retire()
  }

  private async retire(): Promise<void> {
    const previous = this.active
    this.active = undefined
    if (previous) {
      this.closing = previous.stop()
    }
    await this.closing
  }

  async run(req: Extract<JavaRequest, { file: string }>): Promise<JavaResult> {
    const generation = this.generation
    // Keep editor changes ordered while file checks and runtime discovery yield.
    const prepared = this.preparing.then(() => this.prepare(req, generation))
    this.preparing = prepared.then(
      () => undefined,
      () => undefined
    )
    const current = await prepared
    if (!current || current !== this.active) {
      return {}
    }
    clearTimeout(this.idle)
    this.pending++
    try {
      const result = await current.run(req)
      return current === this.active ? result : {}
    } finally {
      if (current === this.active && --this.pending === 0) {
        this.idle = setTimeout(() => {
          void this.retire()
        }, this.idleMs)
      }
    }
  }

  private async prepare(
    req: Extract<JavaRequest, { file: string }>,
    generation: number
  ): Promise<JavaSession | undefined> {
    if (
      generation !== this.generation ||
      (req.method !== 'close' && !(await isAuthorizedJavaFile(this.root, req.file)))
    ) {
      return undefined
    }
    // Idle retirement can start while file authorization is in flight.
    await this.closing
    if (generation !== this.generation) {
      return undefined
    }
    if (!this.active) {
      if (req.method === 'close') {
        return undefined
      }
      const data = join(this.index, createHash('sha256').update(this.root).digest('hex'))
      const launch = await javaLaunch(data)
      if (generation !== this.generation) {
        return undefined
      }
      const current: JavaSession = new JavaSession(
        this.root,
        launch,
        (e) => {
          if (current === this.active) {
            this.emit(e)
          }
        },
        () => {
          if (current === this.active) {
            this.active = undefined
            clearTimeout(this.idle)
            this.pending = 0
          }
        }
      )
      this.active = current
    }
    return this.active
  }
}
