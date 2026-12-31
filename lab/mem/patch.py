"""patch.py <tree>: the same measuring probe in every build. It is off unless /tmp/lab-mem/conf.json exists."""
import pathlib
import sys

tree = pathlib.Path(sys.argv[1])
main = tree / 'src/main/orcad/main.ts'
main.write_text(
    main.read_text()
    + """
import * as labFs from 'node:fs'
if (labFs.existsSync('/tmp/lab-mem/conf.json')) {
  const labGc = async (): Promise<void> => {
    const bun = (globalThis as any).Bun
    if (bun) {
      bun.gc(true)
      return
    }
    const v8 = await import('node:v8')
    const vm = await import('node:vm')
    v8.setFlagsFromString('--expose-gc')
    const collect = vm.runInNewContext('gc') as () => void
    collect()
    collect()
  }
  const labNote = (kind: string): void =>
    labFs.appendFileSync(
      `/tmp/lab-mem/probe-${process.pid}.jsonl`,
      `${JSON.stringify({ kind, at: Date.now(), bun: !!(globalThis as any).Bun, ...process.memoryUsage() })}\\n`
    )
  setInterval(() => {
    labNote('tick')
    if (labFs.existsSync('/tmp/lab-mem/gc')) {
      labFs.rmSync('/tmp/lab-mem/gc', { force: true })
      void labGc().then(() => labNote('gc'))
    }
  }, 1000).unref()
}
"""
)
screens = tree / 'src/main/runtime/terminal/output/headless-screens-part.ts'
text = screens.read_text()
name = '  async serializeAuthoritativeTerminalBuffer(\n'
assert text.count(name) == 1
text = text.replace(
    name,
    """  async serializeAuthoritativeTerminalBuffer(
    ptyId: string,
    opts: { scrollbackRows?: number } = {}
  ): Promise<RuntimeTerminalBufferSnapshot | null> {
    const picture = await this.labPicture(ptyId, opts)
    let delay = 0
    try {
      delay = JSON.parse(labFs.readFileSync('/tmp/lab-mem/conf.json', 'utf8')).delay
      labFs.appendFileSync('/tmp/lab-mem/pictures.jsonl', `${JSON.stringify({ at: Date.now(), rows: opts.scrollbackRows ?? null, size: picture?.data.length ?? 0 })}\\n`)
    } catch {}
    if (delay > 0) {
      await new Promise((resolve) => setTimeout(resolve, delay))
    }
    return picture
  }

  private async labPicture(
""",
)
screens.write_text("import * as labFs from 'node:fs'\n" + text)
