import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** Times what a first launch does with each helper: clone it, then verify the clone. */
export function timeHelperCopies(appPath, scratch) {
  const helpers = {
    node: join(appPath, 'Contents/Helpers/Orca Agents.app'),
    'bun-aot': join(appPath, 'Contents/Resources/runtime/bun-aot/Orca Agents.app')
  }
  const timed = (program, args) => {
    const start = performance.now()
    const { status } = spawnSync(program, args)
    return `${Math.round(performance.now() - start)}ms(${status})`
  }
  for (const round of [1, 2]) {
    for (const [runtime, source] of Object.entries(helpers)) {
      const directory = join(scratch, `copy-timing-${runtime}-${round}`)
      mkdirSync(directory)
      const copy = join(directory, 'Orca Agents.app')
      console.log(
        `[copy-timing] ${runtime} round=${round} sourceDetails=${timed('/usr/bin/codesign', ['-dvvv', source])} clone=${timed('/bin/cp', ['-cR', source, copy])} verify=${timed('/usr/bin/codesign', ['--verify', '--strict', copy])} verifyAgain=${timed('/usr/bin/codesign', ['--verify', '--strict', copy])}`
      )
      rmSync(directory, { recursive: true, force: true })
    }
  }
}
