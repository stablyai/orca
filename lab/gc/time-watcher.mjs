// LAB ONLY: prints how long the first watcher took, and lets it take up to 80 s.
import { readFileSync, writeFileSync } from 'node:fs'
const f = 'src/main/orcad/native-runtime/orcad-runtime-native-preflight.ts'
let s = readFileSync(f, 'utf8')
const swap = (a, b) => {
  if (s.split(a).length !== 2) throw new Error(`not once: ${a}`)
  s = s.replace(a, b)
}
swap('WATCHER_READINESS_TIMEOUT_MS = 15_000', 'WATCHER_READINESS_TIMEOUT_MS = 80_000')
swap('    timer = setTimeout(() => {', '    const labStart = performance.now()\n    timer = setTimeout(() => {')
swap(
  '    await delivered\n',
  '    await delivered\n    console.error(`WATCHER_MS ${Math.round(performance.now() - labStart)}`)\n'
)
writeFileSync(f, s)
