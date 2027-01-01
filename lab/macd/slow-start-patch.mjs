// SCRATCH, CI only: adds the SLOWSTART steps to the launchd proof of the commit under test. Touches no product file.
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const dir = 'config/scripts/runtime-verification/macos-launchd-daemon'
const edit = (name, from, to) => {
  const path = join(dir, name)
  const text = readFileSync(path, 'utf8')
  if (text.split(from).length !== 2) {
    throw new Error(`${name}: expected once: ${from}`)
  }
  writeFileSync(
    path,
    text.replace(from, () => to)
  )
}
copyFileSync(join(import.meta.dirname, 'slow-start-proof.ts'), join(dir, 'slow-start-proof.ts'))
edit(
  'launchd-daemon-proof.ts',
  "if (phase === 'privacy-node')",
  "if (phase.startsWith('slow-')) {\n    await slowStart()\n  } else if (phase === 'privacy-node')"
)
edit(
  'launchd-daemon-proof.ts',
  'import { recordPrivacy }',
  "import { slowStart } from './slow-start-proof'\nimport { recordPrivacy }"
)
const steps = [
  'prepare',
  'early',
  'control',
  'first',
  'good',
  'first-again',
  'second',
  'third',
  'exits'
]
edit(
  'run-launchd-daemon-proof.mjs',
  "if (process.argv[2] === 'performance' ||",
  `if (process.argv[2] === 'slow') {
  let red = 0
  for (const step of ${JSON.stringify(steps)}) {
    try {
      runPhase(\`slow-\${step}\`)
    } catch {
      red++
    }
  }
  process.exitCode = red ? 1 : 0
} else if (process.argv[2] === 'performance' ||`
)
