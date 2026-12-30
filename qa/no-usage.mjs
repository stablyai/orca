// no usage data from a published build: DO_NOT_TRACK is set and the server's name leads nowhere. Nothing is started unless both are proved
import { appendFileSync } from 'node:fs'
import * as q from './lib.mjs'
export function noUsage(d = 'qarun') {
  const H = 'us.i.posthog.com', root = (c) => q.wsl('-d', d, '-u', 'root', '-e', 'bash', '-c', c); process.env.DO_NOT_TRACK = '1'
  appendFileSync('C:\\Windows\\System32\\drivers\\etc\\hosts', `\r\n0.0.0.0 ${H}\r\n0.0.0.0 us-assets.i.posthog.com\r\n0.0.0.0 app.posthog.com\r\n`); q.sh('ipconfig', ['/flushdns']); root(`printf '0.0.0.0 ${H}\\n' >> /etc/hosts`)
  const win = q.sh('curl.exe', ['--noproxy', '*', '-m', '8', '-sS', '-o', 'NUL', '-w', 'HTTP %{http_code}', `https://${H}/`], 15000), wsl = root(`curl -m 8 -sS -o /dev/null -w 'HTTP %{http_code}' https://${H}/ 2>&1`); q.log(`USAGE DATA off before the first start; its server from Windows: ${win.trim()}; from the distro: ${wsl.trim()}`)
  if (/HTTP [1-5]/.test(win) || /HTTP [1-5]/.test(wsl)) { q.log('SETUP: usage data is not surely off, nothing was started'); process.exit(0) }
}
