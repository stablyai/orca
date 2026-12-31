"""escape_check.py: lab-qp's terminal, driven by fixed steps. A viewer opens, or gets a picture, while the program is inside an escape."""
import re

from name_check import once

DRIVER = r"""
type Hands = Record<string, any>
type Script = {
  /** When this process learns of the terminal: before the viewer opens it, or behind that. */
  reattach: '' | 'before' | 'after'
  parts: string[]
  /** Parts that arrive before, and while, the first picture is taken. */
  before?: number
  during?: number
  steps: (h: Hands) => Promise<void>
}
const ESCAPES: Record<string, string> = {
  title: '\x1b]0;title\x07',
  'title with a wide character': '\x1b]0;a\u{1d4b3}b\x07',
  'title, long ending': '\x1b]0;title\x1b\\',
  clipboard: '\x1b]52;c;aGVsbG8=\x07',
  folder: '\x1b]7;file://h/dir\x1b\\',
  status: '\x1b]9999;{"state":"working","prompt":"p","agentType":"claude"}\x07',
  colour: '\x1b[38;2;200;30;5m',
  'title ended by ST': '\x1b]0;title\x9c',
  'clipboard, long ending': '\x1b]52;c;aGVsbG8=\x1b\\',
  'clipboard ended by ST': '\x1b]52;c;aGVsbG8=\x9c',
  'clipboard cancelled by CAN': '\x1b]52;c;aGVsbG8=\x18',
  'clipboard cancelled by SUB': '\x1b]52;c;aGVsbG8=\x1a',
  'clipboard ended by a colour': '\x1b]52;c;aGVsbG8=\x1b[31m',
  'status, long ending': '\x1b]9999;{"state":"working","prompt":"p","agentType":"claude"}\x1b\\',
  'colour question': '\x1b]11;?\x07',
  'colour question, long ending': '\x1b]11;?\x1b\\',
  'setting question': '\x1bP$qm\x1b\\',
  'setting question ended by ST': '\x1bP$qm\x9c',
  'setting question cancelled by CAN': '\x1bP$qm\x18',
  'setting question ended by a colour': '\x1bP$qm\x1b[31m',
  'capability question': '\x1bP+q544e\x1b\\',
  'APC': '\x1b_Gi=1,a=q;AAAA\x1b\\',
  'APC ended by ST': '\x1b_Gi=1,a=q;AAAA\x9c',
  'PM': '\x1b^private\x1b\\',
  'SOS': '\x1bXstart\x1b\\',
  'never finished title': '\x1b]0;title and all that follows',
  'never finished colour': '\x1b[38;2;200;30'
}
const situations = (rest: string, half: number): Record<string, Omit<Script, 'reattach'>> => {
  const two = [rest.slice(0, half), rest.slice(half)]
  const all = async (h: Hands, n: number) => {
    for (; n > 0; n--) {
      h.deliver(h.say())
      await sleep(3)
    }
  }
  const later = [...two, 'more\r\n']
  return {
    'first picture, then the rest': { parts: [rest], steps: (h) => all(h, 1) },
    'first picture, rest in two': { parts: two, steps: (h) => all(h, 2) },
    'half before the first picture': { parts: two, before: 1, steps: (h) => all(h, 1) },
    'half while it is taken': { parts: two, during: 1, steps: (h) => all(h, 1) },
    'all while it is taken': { parts: later, during: 2, steps: (h) => all(h, 1) },
    'pushed picture, then the rest': {
      parts: later,
      steps: async (h) => {
        h.overflow()
        await sleep(20)
        h.net()
        await all(h, 3)
      }
    },
    'half, pushed picture, the rest': {
      parts: later,
      steps: async (h) => {
        await all(h, 1)
        h.overflow()
        await sleep(20)
        h.net()
        await all(h, 2)
      }
    },
    'half unsent, pushed picture, the rest': {
      parts: later,
      steps: async (h) => {
        h.credit(1)
        h.deliver(h.say())
        h.overflow()
        await sleep(20)
        h.ack()
        h.net()
        h.credit(1 << 20)
        await all(h, 2)
      }
    },
    'a repaint without an ask, then the rest': {
      parts: later,
      steps: async (h) => {
        h.resync()
        await sleep(20)
        h.net()
        await all(h, 3)
      }
    },
    'half, a repaint without an ask, the rest': {
      parts: later,
      steps: async (h) => {
        await all(h, 1)
        h.resync()
        await sleep(20)
        h.net()
        await all(h, 2)
      }
    },
    'asked picture, then the rest': {
      parts: later,
      steps: async (h) => {
        h.askPicture()
        await sleep(20)
        h.net()
        await all(h, 3)
      }
    },
    'asked picture, half meanwhile': {
      parts: later,
      steps: async (h) => {
        h.askPicture()
        await sleep(1)
        h.deliver(h.say())
        await sleep(20)
        h.net()
        await all(h, 2)
      }
    },
    'all behind two pushed pictures': {
      parts: later,
      steps: async (h) => {
        h.overflow()
        await sleep(20)
        h.credit(1)
        h.say()
        h.flush()
        h.say()
        h.flush()
        h.overflow()
        await sleep(20)
        h.ack()
        h.net()
        h.credit(1 << 20)
        await sleep(20)
        await all(h, 1)
      }
    }
  }
}
it('escape', async () => {
  await loadHeadlessEmulator()
  vi.spyOn(console, 'log').mockImplementation(() => {})
  let done = 0
  const lines: string[] = []
  for (const [kind, escape] of Object.entries(ESCAPES)) {
    const after = kind.startsWith('never') ? '' : 'red\x1b[0m\r\nend\r\n'
    const text = `start\r\nhello ${escape}${after}`
    const begin = text.indexOf(escape)
    if (process.env.ONLY && !new RegExp(process.env.ONLY).test(kind)) continue
    // Between every two characters of a string's start and end; its middle is all alike.
    const cuts = Array.from({ length: escape.length }, (_, i) => i + 1).filter((i) => i < 9 || i > escape.length - 5)
    for (const at of cuts) {
      // Every case leaves memory behind, and all in one process took more than a CI machine has.
      if (process.env.SHARD && (Object.keys(ESCAPES).indexOf(kind) * 11 + at) % 28 !== Number(process.env.SHARD) - 1) continue
      const from = begin + at
      const rest = text.slice(from)
      const left = escape.length - at
      const halves = [...new Set([Math.max(1, Math.floor(left / 2)), 1, left - 1, left].filter((n) => n > 0))]
      for (const reattach of ['', 'before', 'after'] as const)
        for (const [title, script] of halves.flatMap((half, i) =>
          Object.entries(situations(rest, half))
            .filter(([, { parts }]) => i === 0 || parts.length > 1)
            .map(([name, script]) => [`${name}, ${half} first`, script] as const)
        )) {
          seed = 7919
          feat = {}
          weighted = false
          ;(globalThis as any).__gfx = false
          vi.useFakeTimers({ now: 1e12 })
          let over = false
          const all = text.slice(0, from) + script.parts.join('')
          const work = run(all, from, { ...script, reattach }).finally(() => {
            over = true
          })
          work.catch(() => {})
          for (let i = 0; !over && i < 60000; i++) await vi.advanceTimersByTimeAsync(1)
          const got = await work
          vi.useRealTimers()
          const t = new Headless({ cols: 200, rows: 24, scrollback: 5000, allowProposedApi: true })
          await new Promise<void>((r) => t.write(all.replace(/\x1b\]9999;[^\x07\x1b]*(?:\x07|\x1b\\|$)/g, ''), r))
          const words = (s: string) => s.split('|').map((l) => l.split('~')[0]).join('|')
          const sees = cells(t)
          const screen = words(got.screen) !== words(sees) ? 'TEXT' : got.screen !== sees ? 'COLOUR' : 'right'
          t.dispose()
          done++
          lines.push([kind, `at ${at}`, reattach ? `reattached ${reattach}` : 'known', title, screen, got.seen.join(' ') || '-'].join(' | '))
        }
    }
  }
  appendFileSync(process.env.OUTLOG!, `${lines.join('\n')}\nTOTAL ${process.env.RUNS} fixed ${done}\n`)
}, 2300000)
"""

STEPS = r"""  const leaks: string[] = []
  await script.steps({
    say,
    flush: () => s.outputBatcher.flush(),
    net,
    deliver: () => {
      s.outputBatcher.flush()
      net()
    },
    ack,
    credit: (n: number) => {
      s.ackWindowBytes = n
    },
    resync: () => rx.requestResyncSnapshot(rs),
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


def build(qp):
    qp = qp[: qp.index("it('chain', async")]
    start = qp.index("  const leaks: string[] = []\n")
    qp = qp[:start] + STEPS + qp[qp.index("  if (gone) {", start) :]
    qp = once(
        qp,
        "const watch = (t: any, seen: string[], muted = () => false, answers = true) => {\n",
        "const watch = (t: any, seen: string[], muted = () => false, answers = true) => {\n"
        "  t.parser.registerDcsHandler({ intermediates: '+', final: 'q' }, () => {\n    if (!muted()) seen.push('capability')\n    return true\n  })\n"
        "  t._core._inputHandler._parser.registerApcHandler({ final: 'G' }, { start() {}, put() {}, end: (ok: boolean) => {\n    if (ok && !muted()) seen.push('apc')\n    return true\n  } })\n"
        "  t.onData((d: string) => {\n    if (!muted()) for (const _ of d.match(/\\x1bP[01]\\$r/g) ?? []) seen.push('setting')\n  })\n",
    )
    qp = once(qp, "async function run(all: string, from: number) {", "async function run(all: string, from: number, script: Script) {")
    # After a reattach this process knows where the output is, and not what it was.
    qp = once(
        qp,
        "  print(all.slice(0, from))\n",
        "  const attach = () =>\n    runtime.parts.screens.synchronizePtyOutputSequenceFromProvider('t1', { value: from, generation: 'continued', connection: 1 })\n  if (script.reattach === 'before') attach()\n  else if (!script.reattach) print(all.slice(0, from))\n",
    )
    first = "  const first = publishMultiplexInitialSnapshot(state, request, s)\n"
    qp = once(qp, first, "  if (script.reattach === 'after') attach()\n" + first)
    early = qp.index("  if (feat.early)\n    for (")
    qp = (
        qp[:early]
        + """  let part = 0
  const say = () => {
    const text = script.parts[part++]!
    fed += text.length
    print(text)
  }
  for (let i = script.before ?? 0; i > 0; i--) say()
  if (script.during) await sleep(2)
  for (let i = script.during ?? 0; i > 0; i--) say()
"""
        + qp[qp.index("  await first\n", early) :]
    )
    # A picture shows all there is when it is asked for, and takes 5 ms.
    qp, n = re.subn(r"let at =\s+rnd\(12\) === 0 \? fed : [^\n]*\n", "let at = fed\n", qp)
    assert n == 1
    qp = once(qp, "    if (/[\\ud800-\\udbff]/.test(all[at - 1] ?? '')) at += 1\n", "")
    qp = once(qp, "    if (rnd(2)) {\n      await sleep(rnd(4))\n      point('preparing')\n    }\n", "    await sleep(5)\n")
    return qp + DRIVER
