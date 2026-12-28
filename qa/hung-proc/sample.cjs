// Own count next to the check: every 5 s the CPU ticks of each case's process and everything below it
const fs = require('node:fs'), B = '/home/u/qa-hung', cases = process.argv.slice(2), t0 = Date.now()
const stat = (id) => { try { const f = fs.readFileSync(`/proc/${id}/stat`, 'utf8').replace(/^.*\) /s, '').split(' '); return { id, s: f[0], pp: f[1], own: +f[11] + +f[12], kids: +f[13] + +f[14] } } catch { return null } }
const io = (id) => { try { const t = fs.readFileSync(`/proc/${id}/io`, 'utf8'); return `w${/^wchar: (\d+)/m.exec(t)[1]},b${/^write_bytes: (\d+)/m.exec(t)[1]}` } catch (e) { return e.code } }
const look = () => { const all = fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x)).map(stat).filter(Boolean), line = {}
  for (const c of cases) { const pid = fs.readFileSync(`${B}/${c}/slot/.orcad-pid`, 'utf8').trim(), fam = [all.find((x) => x.id === pid)].filter(Boolean); for (let i = 0; i < fam.length; i++) fam.push(...all.filter((x) => x.pp === fam[i].id)); line[c] = fam.map((x) => `${x.id}${x.s}:${x.own}+${x.kids},${io(x.id)}`).join(' ') || 'gone' }
  console.log(`SAMPLE ${Math.round((Date.now() - t0) / 1000)} s ${JSON.stringify(line)}`) }
look(); const i = setInterval(look, 5000); setTimeout(() => clearInterval(i), 130000)
