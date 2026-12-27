// eslint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const COMMAND_MARK = /\x1b\]133;([ACD])[^\x07\x1b]*(?:\x07|\x1b\\)/g
// eslint-disable-next-line no-control-regex -- terminal escape sequences require control chars
const PARTIAL_COMMAND_MARK = /\x1b(?:\](?:1(?:3(?:3(?:;(?:[ACD][^\x07\x1b]{0,256}\x1b?)?)?)?)?)?)?$/

/** Some prompt hooks report a finished command at the first prompt too. Read as the launch
 *  command's own finish, that mark ends a launch Orca has not typed yet, so it is dropped here. */
export class LaunchPromptCommandMarks {
  private state: 'idle' | 'launch-queued' | 'prompt-drawing' = 'idle'
  private carry = ''

  get hasHeldOutput(): boolean {
    return this.carry.length > 0
  }

  launchQueued(): void {
    this.state = 'launch-queued'
  }

  /** `promptStillDrawing`: the prompt, marks included, may still be drawn or redrawn after the launch is typed. */
  launchTyped(promptStillDrawing: boolean): void {
    this.state = promptStillDrawing ? 'prompt-drawing' : 'idle'
  }

  strip(data: string): string {
    if (this.state === 'idle' && this.carry === '') {
      return data
    }
    const input = this.carry + data
    this.carry = this.state === 'idle' ? '' : (PARTIAL_COMMAND_MARK.exec(input)?.[0] ?? '')
    return input
      .slice(0, input.length - this.carry.length)
      .replace(COMMAND_MARK, (mark: string, kind: string) => {
        if (this.state === 'prompt-drawing' && kind !== 'D') {
          this.state = 'idle'
        }
        return this.state === 'idle' || kind === 'A' ? mark : ''
      })
  }

  drain(): string {
    const held = this.carry
    this.carry = ''
    return held
  }
}
