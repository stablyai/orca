// Read-only facts about the CI runner that decide what the launchd proof can show.
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

function sh(script) {
  const { stdout, stderr } = spawnSync('/bin/sh', ['-c', script], {
    encoding: 'utf8',
    timeout: 90_000,
    maxBuffer: 32 * 1024 * 1024
  })
  return `${stdout}${stderr}`.trim()
}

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

export function describePrivacyState(appId) {
  const databases = [
    '/Library/Application Support/com.apple.TCC/TCC.db',
    join(homedir(), 'Library/Application Support/com.apple.TCC/TCC.db')
  ]
  console.log(sh('/usr/bin/csrutil status; /usr/bin/sw_vers -productVersion'))
  for (const database of databases) {
    console.log(
      `[tcc-db] ${database}\n${sh(`sudo /usr/bin/sqlite3 "${database}" "select service, client, auth_value from access where service='kTCCServiceSystemPolicyAllFiles' or client='${appId}'"`)}`
    )
  }
  console.log(sh(`sudo ls -ld "$HOME/Library/"{Safari,Mail,Messages,Cookies,HomeKit,Suggestions}`))
}

/** tccd names the process it held responsible, which is what decides whose grant applies. */
export function printPrivacyDecisions(appId) {
  console.log(
    sh(
      `/usr/bin/log show --last 3m --info --debug --style compact --predicate 'subsystem == "com.apple.TCC"' | grep -F '${appId}' | grep -E 'AUTHREQ_(ATTRIBUTION|RESULT|SUBJECT)|Attribution|AllFiles' | cut -c1-600 | tail -n 40`
    )
  )
}
