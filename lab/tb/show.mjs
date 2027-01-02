// node show.mjs rows.json...: one short block for each run.
import * as fs from 'node:fs'
for (const f of process.argv.slice(2)) {
  for (const v of JSON.parse(fs.readFileSync(f, 'utf8'))) {
    const l = (x) => x && `${x.first}-${x.last} missing ${x.missing} repeated ${x.repeated}`
    console.log(
      `# ${v.name} ${v.rep} ${v.from}->${v.to} ${v.bad ? `BAD ${String(v.bad).slice(0, 300)}` : ''} did ${v.did} old ${v.old} server ${v.server} shells ${v.shells} at75 ${v.at75} first look ${v.firstLookAfter} ms owner kept ${v.owner?.[0] === v.owner?.[1]} ${v.owner?.[1]}`
    )
    console.log(
      '  launch',
      JSON.stringify(v.launch),
      'window',
      JSON.stringify(v.window),
      'size',
      v.size,
      'lines',
      l(v.lines),
      v.failed ?? ''
    )
    for (const s of (v.seen ?? []).slice(0, 4)) {
      console.log(
        '   ',
        s.at,
        (s.alive ?? []).join(','),
        'b',
        s.b,
        'c',
        s.c,
        'new',
        s.fresh,
        s.error ?? ''
      )
    }
    if (v.next) {
      console.log(
        '  next',
        v.next.bad?.slice(0, 200) ?? '',
        v.next.server,
        v.next.shells,
        'b',
        v.next.seen?.b,
        'c',
        v.next.seen?.c,
        'new',
        v.next.seen?.fresh,
        v.next.seen?.error ?? '',
        'lines',
        l(v.next.lines),
        'size',
        v.next.size,
        'moved in',
        v.next.tookOver
      )
    }
    if (process.env.LOG) {
      console.log(`  ${v.steps?.join(' | ')}`)
      for (const x of v.log ?? []) {
        console.log(`    ${x}`)
      }
    }
  }
}
