// SCRATCH, CI only: reading crash reports with every folder permission denied, and a program macOS kills over its signature (RULE.txt, ENDS 2).
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import {
  privacyRows,
  promptsSince
} from '../../config/scripts/runtime-verification/macos-launchd-daemon/macos-privacy-states.mjs'
import * as m from './mac-app.mjs'

const { LAB, DOMAIN, say, verdict, sh, until } = m
const HOME = homedir()
const REPORTS = join(HOME, 'Library/Logs/DiagnosticReports')
const USER_DB = join(HOME, 'Library/Application Support/com.apple.TCC/TCC.db')
const SYSTEM_DB = '/Library/Application Support/com.apple.TCC/TCC.db'

/** What ending a whole login domain sends, shown with plain scripts under a second user. */
async function domainEnd() {
  say('######## a second user domain is ended as a whole')
  sh('sudo /usr/sbin/sysadminctl -addUser labtwo 2>&1')
  const uid = Number(sh('id -u labtwo'))
  if (!(uid > 500) || uid === process.getuid()) {
    say('  no second user', uid)
    return
  }
  say(
    '  domain first:',
    sh(
      `sudo /bin/launchctl asuser ${uid} /usr/bin/true 2>&1; echo $?; sudo /bin/launchctl print user/${uid} 2>&1 | head -4`
    )
  )
  const dir = sh('mktemp -d /private/tmp/lab-domain.XXXXXX')
  sh(`chmod 777 ${dir}`)
  for (const [name, onTerm] of [
    ['polite', 'exit 0'],
    ['deaf', ':']
  ]) {
    const program = `trap 'perl -MTime::HiRes=time -e "print time" > ${dir}/${name}.term; ${onTerm}' TERM; while :; do perl -MTime::HiRes=time -e "print time" > ${dir}/${name}.alive; sleep 0.1; done`
    const plist = join(dir, `${name}.plist`)
    const spec = {
      Label: `lab.${name}`,
      ProgramArguments: ['/bin/bash', '-c', program],
      RunAtLoad: true
    }
    writeFileSync(plist, JSON.stringify(spec))
    execFileSync('/usr/bin/plutil', ['-convert', 'xml1', plist])
    say(
      `  ${name}:`,
      sh(
        `sudo chown root:wheel ${plist}; sudo /bin/launchctl bootstrap user/${uid} ${plist} 2>&1; echo $?`
      )
    )
  }
  await delay(3000)
  say('  alive files:', sh(`ls ${dir}`).replaceAll('\n', ' '))
  const t = Date.now()
  say(
    '  bootout:',
    sh(`sudo /bin/launchctl bootout user/${uid} 2>&1; echo $?`),
    `${Date.now() - t} ms`
  )
  await delay(30_000)
  say(
    '  times:',
    sh(`cd ${dir}; for f in *.term *.alive; do echo "$f $(cat $f)"; done; echo start ${t / 1000}`)
  )
}

/** Orca's signed program as its own launchd job, as the app runs it: no one else's permissions help it. */
async function askAsOrca(name, folder) {
  const script = join(LAB, 'list.cjs')
  const out = join(LAB, `list-${name}.json`)
  const plist = join(LAB, `list-${name}.plist`)
  writeFileSync(
    script,
    `const fs = require('fs'), t = Date.now(); let r
try { const n = fs.readdirSync(process.argv[2]); const f = n.find((x) => /orca.*ips$/i.test(x)); r = { files: n.length, readable: f ? fs.readFileSync(process.argv[2] + '/' + f).length : null } } catch (e) { r = { error: e.code } }
fs.writeFileSync(process.argv[3], JSON.stringify({ ...r, ms: Date.now() - t }))`
  )
  const spec = {
    Label: `orca-lab-list-${name}`,
    ProgramArguments: [m.EXE, script, folder, out],
    EnvironmentVariables: { ELECTRON_RUN_AS_NODE: '1', HOME },
    RunAtLoad: true
  }
  writeFileSync(plist, JSON.stringify(spec))
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', plist])
  const startedAt = new Date(Date.now() - 1_000)
  execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, plist])
  await until(() => existsSync(out), 20_000)
  await delay(8_000)
  const answer = existsSync(out) ? readFileSync(out, 'utf8') : 'no answer, it waits'
  const since = startedAt.toISOString().slice(0, 19).replace('T', ' ')
  const asked = sh(
    `TZ=UTC /usr/bin/log show --start '${since}+0000' --info --style compact --predicate 'process == "tccd"' 2>/dev/null | grep -i 'com.stablyai.orca' | grep -oE 'kTCCService[A-Za-z]+' | sort | uniq -c`
  ).replaceAll(/\s*\n\s*/g, ', ')
  const prompts = promptsSince(startedAt)
  say('LIST', JSON.stringify({ name, answer, asked, prompts: prompts.slice(0, 600) }))
  sh(`/bin/launchctl bootout ${DOMAIN}/${spec.Label}`)
  return { answer, asked, prompts }
}

/** As System Settings writes a refusal, for the app's own signature. */
function deny(db, service) {
  const requirement = sh(`/usr/bin/codesign -d -r- "${m.APP}" 2>/dev/null`)
    .split('designated => ')[1]
    .trim()
  const blob = join(LAB, 'csreq.bin')
  execFileSync('/usr/bin/csreq', ['-r', `=${requirement}`, '-b', blob])
  const hex = readFileSync(blob).toString('hex')
  const sql = `INSERT OR REPLACE INTO access (service, client, client_type, auth_value, auth_reason, auth_version, csreq, flags, indirect_object_identifier_type, indirect_object_identifier, indirect_object_code_identity) VALUES ('kTCCService${service}', 'com.stablyai.orca', 0, 0, 4, 1, X'${hex}', 0, 0, 'UNUSED', NULL);`
  execFileSync('sudo', ['/usr/bin/sqlite3', db, sql])
}

/** A signed program whose file changes under it: macOS kills it with the same signal 9 as a force quit. */
async function signatureKill() {
  say('######## macOS kills a program whose signature no longer fits')
  const dir = join(LAB, 'sign')
  mkdirSync(dir)
  const filler = Array.from({ length: 40_000 }, (_, i) => `x = x * ${i + 3} + ${i};`).join('\n')
  writeFileSync(
    join(dir, 'a.c'),
    `#include <unistd.h>\nvolatile long x = 1;\n__attribute__((noinline)) void late(void) {\n${filler}\n}\nint main(void) { sleep(6); late(); sleep(20); return 0; }\n`
  )
  say(
    '  build:',
    sh(
      `cd "${dir}" && /usr/bin/cc -O0 -o orca-lab-sign a.c 2>&1 && /usr/bin/codesign -f -s - -o runtime,hard,kill orca-lab-sign 2>&1; ls -l orca-lab-sign`
    )
  )
  const label = 'orca-lab-sign'
  const plist = join(dir, 'a.plist')
  const program = join(dir, 'orca-lab-sign')
  writeFileSync(
    plist,
    JSON.stringify({ Label: label, ProgramArguments: [program], RunAtLoad: true })
  )
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', plist])
  const before = new Set(readdirSync(REPORTS))
  execFileSync('/bin/launchctl', ['bootstrap', DOMAIN, plist])
  await delay(2000)
  sh(`/bin/dd if=/dev/zero of="${program}" bs=4096 seek=40 count=20 conv=notrunc 2>&1`)
  await delay(20_000)
  say(
    '  job:',
    sh(
      `/bin/launchctl print ${DOMAIN}/${label} | grep -iE '^.state =|signal|last exit'`
    ).replaceAll(/\s*\n\s*/g, '; ')
  )
  for (const name of readdirSync(REPORTS).filter((n) => !before.has(n) && n.endsWith('.ips'))) {
    const text = readFileSync(join(REPORTS, name), 'utf8')
    const { procName, exception, termination } = JSON.parse(text.slice(text.indexOf('\n')))
    say('SIGN', JSON.stringify({ name, procName, exception, termination }))
  }
  sh(`/bin/launchctl bootout ${DOMAIN}/${label}`)
}

say(sh('sw_vers -productVersion'), sh('uname -m'))
m.install('1.4.329')
// The app's own crash report, so that reading one is tried too.
mkdirSync(REPORTS, { recursive: true })
if (!readdirSync(REPORTS).some((n) => /orca.*ips$/i.test(n))) {
  spawnSync(m.EXE, ['-e', 'process.abort()'], { env: { ELECTRON_RUN_AS_NODE: '1', HOME } })
  await until(() => readdirSync(REPORTS).some((n) => /orca.*ips$/i.test(n)), 30_000)
}
const TCC_FOLDER = join(HOME, 'Library/Application Support/com.apple.TCC')
for (const state of ['undecided', 'denied']) {
  if (state === 'denied') {
    deny(SYSTEM_DB, 'SystemPolicyAllFiles')
    for (const folder of ['Desktop', 'Documents', 'Downloads']) {
      deny(USER_DB, `SystemPolicy${folder}Folder`)
    }
    sh('sudo /usr/bin/killall tccd; sleep 2')
  }
  const rowsBefore = JSON.stringify(privacyRows())
  const own = await askAsOrca(`reports-${state}`, REPORTS)
  const system = await askAsOrca(`system-reports-${state}`, '/Library/Logs/DiagnosticReports')
  verdict(
    JSON.parse(own.answer).readable > 0,
    `${state}: Orca lists the crash report folder and reads a report`,
    own.answer
  )
  verdict(
    JSON.stringify(privacyRows()) === rowsBefore && own.prompts === '' && own.asked === '',
    `${state}: nothing asked, decided or recorded`,
    `${own.asked} ${own.prompts}`
  )
  say('  system folder:', system.answer)
  const guarded = await askAsOrca(`guarded-${state}`, TCC_FOLDER)
  verdict(
    /EPERM/.test(guarded.answer),
    `control, ${state}: macOS refuses this same program a folder that needs full disk access`,
    guarded.answer
  )
}
const desktop = await askAsOrca('desktop-denied', join(HOME, 'Desktop'))
verdict(
  /EPERM/.test(desktop.answer),
  'control, denied: macOS refuses this same program the Desktop',
  desktop.answer
)
await signatureKill()
await domainEnd()
process.exit(m.failures() ? 1 : 0)
