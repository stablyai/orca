// What the host sent for the terminal that counts, all daemons together. rows: [time, daemon, terminal, base64].
export const hostLines = (rows, whole) => {
  const count = (id) => {
    const from = []
    let text = ''
    for (const [at, pid, , data] of rows.filter((x) => x[2] === id)) {
      from.push([text.length, at, pid])
      text += Buffer.from(data, 'base64').toString('latin1')
    }
    // Titles are blanked, not cut, so places stay right.
    // oxlint-disable-next-line no-control-regex
    text = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, (x) => ' '.repeat(x.length))
    const seen = new Map()
    for (const m of text.matchAll(/N (\d+) \./g)) {
      const n = Number(m[1])
      seen.set(n, [...(seen.get(n) ?? []), m.index])
    }
    return { id, from, text, seen }
  }
  const all = [...new Set(rows.map((x) => x[2]))].map(count).filter((x) => x.seen.size)
  const { id, from, text, seen } = all[0] ?? { from: [], text: '', seen: new Map() },
    last = Math.max(0, ...seen.keys()),
    twice = [...seen].filter(([, l]) => l.length > 1),
    gone = []
  for (let n = 1; n <= last; n++) {
    if (!seen.has(n)) {
      gone.push(n)
    }
  }
  return {
    terminals: all.length,
    id,
    lines: seen.size,
    last,
    twice: twice.length,
    missing: gone.length,
    gone: gone.slice(0, 5),
    ...(whole && { goneAll: new Set(gone) }),
    where: twice
      .slice(0, 3)
      .map(([n, l]) => [
        n,
        ...l.map((i) => [
          from.findLast((f) => f[0] <= i)?.slice(1),
          text.slice(Math.max(0, i - 60), i + 60)
        ])
      ])
  }
}
