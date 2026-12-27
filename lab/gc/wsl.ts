// LAB ONLY: the same cleanup through the real WSL transport, with a stand-in daemon in the guest.
import { execFileSync } from 'node:child_process'
import { writeSync } from 'node:fs'
import { createWslOrcadHostTransport } from '@@/main/wsl/orcad/wsl-orcad-host-transport'
import { gcOldOrcadVersions } from '@@/main/managed-server/install/orcad-remote-gc'
import { emptyOrcadActivationRecord } from '@@/main/managed-server/activation/orcad-activation-record'
import { getRemoteHostPlatform } from '@@/main/ssh/remote-host/ssh-remote-platform'
const wsl = (s: string) =>
  execFileSync('wsl.exe', ['-d', 'Ubuntu', '--user', 'root', '--exec', 'sh', '-s'], { encoding: 'utf8', input: `${s}\n` }).trim()
const home = '/root/gc lab'
const slot = (v: string) => `${home}/.orca-remote/orcad-${v}`
const old = '1.0.0+aaaaaaaaaaaa',
  unused = '2.0.0+bbbbbbbbbbbb',
  active = '3.0.0+cccccccccccc'
for (const v of [old, unused, active]) {
  wsl(
    `mkdir -p "${slot(v)}" "${home}/.orca/daemon"; touch "${slot(v)}/.install-complete"; echo 'setInterval(()=>{},1000)' > "${slot(v)}/daemon-entry.js"`
  )
}
wsl(
  `setsid /usr/local/bin/node "${slot(old)}/daemon-entry.js" >/dev/null 2>&1 </dev/null & echo "{\\"pid\\":$!}" > "${home}/.orca/daemon/daemon-v75.pid"; sleep 1`
)
const ls = () => wsl(`ls "${home}/.orca-remote"`).split('\n').sort().join(' ')
const conn = createWslOrcadHostTransport({
  target: { kind: 'wsl', id: 'lab', label: 'lab', distro: 'Ubuntu' } as never,
  user: null as never
})
const collect = () =>
  gcOldOrcadVersions({
    conn,
    host: getRemoteHostPlatform('linux-x64'),
    remoteHome: home,
    userDataDir: `${home}/.orca`,
    currentDirAbsPath: slot(active),
    record: { ...emptyOrcadActivationRecord(), active },
    liveDaemonVersion: active
  } as never)
const say = (l: string) => writeSync(1, `${l}\n`)
say(wsl('uname -a; id -un; ps -ww -eo args= | grep daemon-entry | grep -v grep'))
let bad = 0
const expectThat = (n: string, ok: boolean) => {
  bad += ok ? 0 : 1
  say(`${ok ? 'PASS' : 'FAIL'} wsl ${n}: ${ls()}`)
}
const first = await collect()
expectThat(
  'live daemon keeps its folder, unused one goes',
  say(`first ${first}`) >= 0 && first === false && ls().includes(old) && !ls().includes(unused)
)
wsl(`kill -9 $(sed 's/[^0-9]//g' "${home}/.orca/daemon/daemon-v75.pid"); sleep 1`)
const second = await collect()
expectThat('folder goes once the daemon is gone', second === true && !ls().includes(old))
say(`RESULT wsl ${bad ? 'FAIL' : 'PASS'}`)
process.exit(bad)
