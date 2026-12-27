// STA-36949: where a WSL pane with a drive folder really opens. The commands in pane-cd.json are the app's own, from main and from the PR.
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const out = process.env.QA_OUT
mkdirSync(out, { recursive: true })
const log = (s) => { console.log(s); appendFileSync(join(out, 'log.txt'), s + '\n') }
const cmds = JSON.parse(readFileSync(new URL('./pane-cd.json', import.meta.url), 'utf8'))
const wsl = (args) => { const t = performance.now(), r = spawnSync('wsl.exe', args, { encoding: 'utf8', timeout: 60000, windowsHide: true }); return { ms: Math.round(performance.now() - t), code: r.status, out: (r.stdout ?? '').replaceAll('\0', '').trim(), err: (r.stderr ?? '').replaceAll('\0', '').trim() } }
const tabs = JSON.parse(readFileSync(new URL("./pane-tab.json", import.meta.url), "utf8"))
const tab = (name, d, at) => { for (const step of Object.keys(tabs).filter((k) => k.startsWith(at + " |"))) for (const kind of ["main", "fixed"]) { const r = wsl(["-d", d, "--exec", "sh", "-c", tabs[step][kind] + " && printf '%s | %s' \"$PWD\" \"$(cat who 2>/dev/null)\""]); log(`TAB ${name} | ${step} | ${kind}: ${r.out} | exit ${r.code} | ${r.err}`) } }
const root = (d, s) => { const r = wsl(['-d', d, '-u', 'root', '--exec', 'sh', '-c', s]); log(`  setup ${d}: exit ${r.code} ${r.out} ${r.err}`) }
const stop = (d) => wsl(['--terminate', d])
const open = (name, d, cwds = ['C:\\qacd\\proj']) => {
  for (const cwd of cwds) for (const kind of ['main', 'fixed']) {
    const r = wsl(['-d', d, '--exec', 'sh', '-c', `${cmds[cwd][kind]} && printf '%s | %s' "$PWD" "$(cat who 2>/dev/null)"`])
    log(`RESULT ${name} | ${cwd} | ${kind}: ${r.out} | exit ${r.code} | ${r.ms} ms | ${r.err}`)
  }
}
for (const f of ['proj', 'real', 'other', "sp ace\\it's"]) { mkdirSync(`C:\\qacd\\${f}`, { recursive: true }); writeFileSync(`C:\\qacd\\${f}\\who`, `drive ${f}`) }
log(spawnSync('cmd.exe', ['/c', 'mklink /J C:\\qacd\\link C:\\qacd\\real'], { encoding: 'utf8' }).stdout)
const all = Object.keys(cmds).filter((c) => c.startsWith('C:')), D = 'qarun', M = 'qastop'
log(wsl(['-d', D, '--exec', 'sh', '-c', 'uname -r; grep /mnt/c /proc/self/mountinfo; ls -l /bin/sh; wslpath -u "C:\\\\"']).out)
root(D, 'mkdir -p /srv/other /mnt/c/mine && echo own > /srv/other/who && echo own > /mnt/c/mine/who'); tab('plain', D, '/mnt'); open('plain', D, all); open('plain again', D, all)
root(D, 'mount -t tmpfs none /mnt/c/qacd && mkdir /mnt/c/qacd/proj && echo unrelated > /mnt/c/qacd/proj/who'); open('tmpfs over a parent', D); tab('covered', D, '/mnt'); root(D, 'umount /mnt/c/qacd')
root(D, 'mkdir -p /srv/x && echo unrelated > /srv/x/who && mount --bind /srv/x /mnt/c/qacd/proj'); open('Linux folder bound over it', D); root(D, 'umount /mnt/c/qacd/proj')
root(D, 'mount --bind /mnt/c/qacd/other /mnt/c/qacd/proj'); open('another drive folder bound over it', D); root(D, 'umount /mnt/c/qacd/proj')
root(D, 'mount -t tmpfs none /mnt/c && mkdir -p /mnt/c/qacd/proj && echo unrelated > /mnt/c/qacd/proj/who'); open('tmpfs over the whole drive', D); root(D, 'umount /mnt/c'); open('plain after', D)
// A real SMB share of this throwaway runner, mounted by the distro itself at /mnt/z; Windows has no Z:.
const ps = (c) => { const r = spawnSync('pwsh', ['-NoProfile', '-Command', c], { encoding: 'utf8' }); log(`  windows: exit ${r.status} ${(r.stdout + r.stderr).trim()}`) }
for (const f of ['proj', 'deep\\proj']) { mkdirSync(`C:\\qashare\\${f}`, { recursive: true }); writeFileSync(`C:\\qashare\\${f}\\who`, `share ${f}`) }
const pw = `Qa-${crypto.randomUUID()}`
ps(`New-LocalUser qashare -Password (ConvertTo-SecureString '${pw}' -AsPlainText -Force) | Out-Null; icacls C:\\qashare /grant 'qashare:(OI)(CI)F' | Out-Null; New-SmbShare -Name qashare -Path C:\\qashare -FullAccess qashare | Out-Null; New-NetFirewallRule -DisplayName qashare -Direction Inbound -Protocol TCP -LocalPort 445 -Action Allow | Out-Null`)
const cifs = (at) => `ip=$(ip route show default | cut -d" " -f3); modprobe cifs; mkdir -p ${at} && mount -i -t cifs //$ip/qashare ${at} -o ip=$ip,unc="\\\\\\\\$ip\\\\qashare",username=qashare,password=${pw},vers=3.0,uid=1000; grep cifs /proc/self/mountinfo`
root(D, cifs('/mnt/z')); open('cifs at /mnt/z', D, ['Z:\\proj', 'Z:\\deep\\proj'])
root(D, 'umount /mnt/z'); root(D, cifs('/mnt/z/deep')); open('cifs over a parent inside /mnt/z', D, ['Z:\\deep\\proj']); root(D, 'umount /mnt/z/deep')
root(D, 'rmdir /mnt/z/deep /mnt/z; ls -ld /mnt/z; true'); root(D, cifs('/media/nas')); root(D, 'ln -s /media/nas /mnt/z')
open('cifs elsewhere, /mnt/z links to it', D, ['Z:\\proj', 'Z:\\deep\\proj'])
root(D, cifs('/media/nas/deep')); open('another share deeper behind the link', D, ['Z:\\deep\\proj']); root(D, 'umount /media/nas/deep')
root(D, 'mkdir -p /srv/x/proj && echo unrelated > /srv/x/proj/who && mount --bind /srv/x /media/nas/deep'); open('Linux folder over a parent behind the link', D, ['Z:\\deep\\proj']); root(D, 'umount /media/nas/deep')
root(D, 'ln -sfn /media/nas/deep /mnt/z'); open('/mnt/z links to a folder of the share', D, ['Z:\\proj'])
root(D, 'ln -sfn /srv/x /mnt/z'); open('/mnt/z links to a Linux folder', D, ['Z:\\proj']); root(D, 'rm /mnt/z; umount /media/nas')
root(D, 'umount -l /mnt/c && mkdir -p /mnt/c/qacd/proj && echo unrelated > /mnt/c/qacd/proj/who; wslpath -u "C:\\\\"'); open('drive not mounted, own folder', D)
root(M, 'printf "\\n[automount]\\nroot = /\\n" >> /etc/wsl.conf'); stop(M)
root(M, 'mkdir -p /mnt/c/qacd/proj && echo unrelated > /mnt/c/qacd/proj/who; grep C: /proc/self/mountinfo'); open('drives at /c, own /mnt/c', M, all); root(M, 'mkdir -p /srv/other /mnt/c/mine && echo own > /srv/other/who && echo own > /mnt/c/mine/who'); tab('plain', M, 'drives at /')
root(M, 'mount -t tmpfs none /c/qacd && mkdir /c/qacd/proj && echo unrelated > /c/qacd/proj/who'); tab('covered', M, 'drives at /'); open('drives at /c, covered, own /mnt/c', M)
log(JSON.stringify(wsl(['--import', 'qaone', `${process.env.RUNNER_TEMP}\\wsl\\qaone`, `${process.env.RUNNER_TEMP}\\wsl\\u.wsl`, '--version', '1'])))
log(wsl(['-d', 'qaone', '--exec', 'sh', '-c', 'uname -r; grep /mnt/c /proc/self/mountinfo; cat /proc/self/fdinfo/0']).out)
open('WSL 1', 'qaone', all)
