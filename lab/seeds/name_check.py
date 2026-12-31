"""name_check.py: lab-qp's terminal, driven by fixed steps instead of random ones. Each step list asks for one thing, and prints how many answers the program got."""
import re

DRIVER = r"""
const QUERY_KINDS: [string, string][] = [
  ['name', '\x1b[>0q'],
  ['name', '\x1b[>q'],
  ['reply', '\x1b[c']
]
type Hands = Record<string, any>
type Case = { parts: string[]; feat?: Record<string, boolean>; steps: (h: Hands) => Promise<void> }
const cases = (q: string): Record<string, Case> => {
  const all: Record<string, Case> = {
    live: { parts: [`a${q}b`], steps: async (h) => h.deliver(h.say()) },
    'covered, arrives before its picture': {
      parts: [`a${q}b`],
      steps: async (h) => {
        h.say()
        h.flush()
        h.askPicture()
        await sleep(2)
        h.net()
        await sleep(20)
        h.net()
      }
    },
    'covered, server still gathers it': {
      parts: [`a${q}b`],
      steps: async (h) => {
        h.say()
        h.askPicture()
        await sleep(20)
        h.net()
      }
    },
    'held behind an older picture': {
      parts: [`a${q}b`],
      steps: async (h) => {
        h.askPicture()
        await sleep(1)
        h.deliver(h.say())
        await sleep(20)
        h.net()
      }
    },
    'held by the server for credit': {
      parts: ['x'.repeat(300), `a${q}b`],
      steps: async (h) => {
        h.credit(1)
        h.deliver(h.say())
        h.deliver(h.say())
        await sleep(20)
        h.ack()
        h.net()
      }
    },
    'held by the server, then dropped for a picture': {
      parts: ['x'.repeat(300), `a${q}b`, 'more'],
      steps: async (h) => {
        h.credit(1)
        h.deliver(h.say())
        h.deliver(h.say())
        h.overflow()
        await sleep(20)
        h.ack()
        h.net()
        await sleep(20)
        h.deliver(h.say())
      }
    },
    'sent, then a pushed picture': {
      parts: [`a${q}b`],
      steps: async (h) => {
        h.say()
        h.flush()
        h.overflow()
        await sleep(20)
        h.net()
      }
    }
  }
  for (let k = 1; k < q.length; k++)
    all[`live, cut at ${k}`] = {
      parts: [`a${q.slice(0, k)}`, `${q.slice(k)}b`],
      steps: async (h) => {
        h.deliver(h.say())
        await sleep(5)
        h.deliver(h.say())
      }
    }
  for (let k = 1; k < q.length; k++)
    all[`held behind an older picture, cut at ${k}`] = {
      parts: [`a${q.slice(0, k)}`, `${q.slice(k)}b`],
      steps: async (h) => {
        h.askPicture()
        await sleep(1)
        h.deliver(h.say())
        h.deliver(h.say())
        await sleep(20)
        h.net()
      }
    }
  for (const [name, on] of [
    ['hidden', { hide: true }],
    ['hidden and paused', { hide: true, pause: true, notice: true }],
    ['hidden with pictures', { hide: true, gfx: true }]
  ] as [string, Record<string, boolean>][]) {
    all[`asked while ${name}`] = {
      parts: [`a${q}b`],
      feat: on,
      steps: async (h) => {
        h.flip()
        await sleep(5)
        h.deliver(h.say())
        await sleep(20)
        h.flip()
        await sleep(20)
        h.net()
      }
    }
    all[`on its way when ${name}`] = {
      parts: [`a${q}b`],
      feat: on,
      steps: async (h) => {
        h.say()
        h.flush()
        h.flip()
        h.net()
        await sleep(20)
        h.flip()
        await sleep(20)
        h.net()
      }
    }
  }
  return all
}
it('name', async () => {
  await loadHeadlessEmulator()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  let done = 0
  for (const [kind, q] of QUERY_KINDS)
    for (const [title, c] of Object.entries(cases(q)))
      for (const n of [1, 2, 3, 4]) {
        seed = n * 7919
        for (let i = 0; i < 5; i++) rnd(9)
        feat = { ...c.feat }
        weighted = false
        ;(globalThis as any).__gfx = false
        vi.useFakeTimers({ now: 1e12 })
        let over = false
        const work = run('start\r\n' + c.parts.join(''), 7, c).finally(() => {
          over = true
        })
        work.catch(() => {})
        for (let i = 0; !over && i < 60000; i++) await vi.advanceTimersByTimeAsync(1)
        const got = await work
        vi.useRealTimers()
        done++
        appendFileSync(
          process.env.OUTLOG!,
          `${JSON.stringify(q)} | ${title} | ${n} | ${got.seen.filter((x: string) => x === kind).length}\n`
        )
      }
  appendFileSync(process.env.OUTLOG!, `TOTAL ${process.env.RUNS} fixed ${done}\n`)
})
"""

STEPS = r"""  const leaks: string[] = []
  let part = 0
  await script.steps({
    say: () => {
      const text = script.parts[part++]!
      fed += text.length
      print(text)
    },
    flush: () => s.outputBatcher.flush(),
    net,
    deliver: () => {
      s.outputBatcher.flush()
      net()
    },
    ack,
    flip,
    credit: (n: number) => {
      s.ackWindowBytes = n
    },
    askPicture: () => {
      session.markHiddenOutputRestoreNeeded()
      session.requestHiddenOutputRestoreIfNeeded()
    },
    overflow: () => {
      s.ackPendingOutputOverflowed = true
      void state.sendAckRecoverySnapshot(s)
    }
  })
  if (fed !== all.length) throw new Error('the steps left output unsaid')
"""


def once(text, old, new):
    assert text.count(old) == 1, (text.count(old), old)
    return text.replace(old, new)


def build(qp):
    qp = qp[: qp.index("it('chain', async")]
    start = qp.index("  const leaks: string[] = []\n")
    qp = qp[:start] + STEPS + qp[qp.index("  if (gone) {", start) :]
    qp = once(qp, "async function run(all: string, from: number) {", "async function run(all: string, from: number, script: Case) {")
    qp = once(qp, "const KINDS: [string, RegExp, RegExp][] = [\n", "const KINDS: [string, RegExp, RegExp][] = [\n  ['name', /\\x1bP>\\|xterm\\.js/g, /\\x1b\\[>0?q/g],\n")
    # A picture shows all there is when it is asked for, and takes 5 ms.
    qp, n = re.subn(r"let at =\s+rnd\(12\) === 0 \? fed : [^\n]*\n", "let at = fed\n", qp)
    assert n == 1
    qp = once(qp, "    if (rnd(2)) {\n      await sleep(rnd(4))\n      point('preparing')\n    }\n", "    await sleep(5)\n")
    return qp + DRIVER
