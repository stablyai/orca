// What a gh command reads, looked at before gh does. A pipe can be read only once, so what came from
// one is handed on: stdin as stdin, and a shell's <(…) as a private file that is gone afterwards.
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export class ReadInputs {
  private stdin: Buffer | undefined
  private readonly pipes = new Map<string, Buffer>()

  read(file: string): string {
    if (file === '-') {
      return (this.stdin ??= readFileSync(0)).toString('utf8')
    }
    const kept = this.pipes.get(file) ?? readFileSync(file)
    if (!statSync(file).isFile()) {
      this.pipes.set(file, kept)
    }
    return kept.toString('utf8')
  }

  async handOn<T>(
    args: readonly string[],
    run: (args: readonly string[], stdin: Buffer | undefined) => Promise<T>
  ): Promise<T> {
    if (this.pipes.size === 0) {
      return await run(args, this.stdin)
    }
    const folder = mkdtempSync(join(tmpdir(), 'orca-gh-'))
    try {
      const copies = [...this.pipes].map(([file, bytes], index) => {
        const copy = join(folder, String(index))
        writeFileSync(copy, bytes, { mode: 0o600 })
        return { file, copy }
      })
      const again = args.map((arg, index) => {
        // A raw field's value is text, also where it reads like a file.
        const isText =
          /^(-f.|--raw-field=)/.test(arg) || /^(-f|--raw-field)$/.test(args[index - 1] ?? '')
        const from = isText
          ? undefined
          : copies.find(
              ({ file }) => arg === file || arg.endsWith(`=${file}`) || arg.endsWith(`@${file}`)
            )
        return from ? arg.slice(0, arg.length - from.file.length) + from.copy : arg
      })
      return await run(again, this.stdin)
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  }
}
