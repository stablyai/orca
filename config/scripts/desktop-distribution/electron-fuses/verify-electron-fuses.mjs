// Reads the fuse wire of packaged apps (Orca.app, Orca.exe or the Linux executable) and fails
// unless each carries Orca's fuses, so a signed or downloaded build can be checked after packaging.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const { describeElectronFuses, packagedElectronFuseProblems } = createRequire(import.meta.url)(
  './electron-fuse-policy.cjs'
)

const paths = process.argv.slice(2)
if (paths.length === 0) {
  console.error('Usage: verify-electron-fuses.mjs <Orca.app | Orca.exe | linux executable>...')
  process.exit(2)
}

let failed = false
for (const packagedPath of paths.map((path) => resolve(path))) {
  const problems = packagedElectronFuseProblems(packagedPath)
  if (problems.length > 0) {
    failed = true
    console.error(`[electron-fuses] ${packagedPath}\n  ${problems.join('\n  ')}`)
    continue
  }
  console.log(`[electron-fuses] ${packagedPath}\n${describeElectronFuses(packagedPath).join('\n')}`)
}
process.exit(failed ? 1 : 0)
