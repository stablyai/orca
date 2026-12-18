import { describe, expect, it } from 'vitest'
import {
  PullRequestLabelEdits,
  gitLabLabelScope,
  type LabelDelta
} from './pull-request-label-edits'

type Pending = { delta: LabelDelta; resolve: () => void; reject: () => void }

function harness(confirmed: string[], scoped = false) {
  const writes: Pending[] = []
  const timers: (() => void)[] = []
  const saved: string[][] = []
  const retries: (() => void)[] = []
  const edits = new PullRequestLabelEdits(confirmed, {
    scoped,
    write: (delta) =>
      new Promise<void>((resolve, reject) => writes.push({ delta, resolve, reject })),
    // The controlled clock: a stale timer fires only when the test runs it.
    schedule: (run) => {
      let live = true
      timers.push(() => live && run())
      return () => {
        live = false
      }
    },
    onChange: () => {},
    onSaved: (next) => saved.push(next),
    onFailed: (retry) => retries.push(retry)
  })
  const settle = () => new Promise((r) => setTimeout(r, 0))
  return { edits, writes, timers, saved, retries, settle }
}

describe('PullRequestLabelEdits', () => {
  it('batches toggles into one write, reverts a refusal, and retries only when asked', async () => {
    const h = harness(['bug'])
    h.edits.toggle('docs')
    h.edits.toggle('bug')
    h.edits.close()
    h.timers.forEach((fire) => fire())
    expect(h.edits.view()).toEqual(['docs'])
    expect(h.writes.map((w) => w.delta)).toEqual([{ add: ['docs'], remove: ['bug'] }])

    h.writes[0].reject()
    await h.settle()
    expect(h.edits.view()).toEqual(['bug'])
    expect(h.writes).toHaveLength(1)
    expect(h.retries).toHaveLength(1)

    h.retries[0]()
    expect(h.writes.map((w) => w.delta)).toEqual([
      { add: ['docs'], remove: ['bug'] },
      { add: ['docs'], remove: ['bug'] }
    ])
    h.writes[1].resolve()
    await h.settle()
    expect(h.saved).toEqual([['docs']])
  })

  it('sends nothing for edits that cancel out', () => {
    const h = harness(['bug'])
    h.edits.toggle('docs')
    h.edits.toggle('docs')
    h.edits.toggle('bug')
    h.edits.toggle('bug')
    h.edits.close()
    expect(h.writes).toHaveLength(0)
    expect(h.edits.view()).toEqual(['bug'])
  })

  it('holds edits made during a save and sends them after it settles', async () => {
    const h = harness([])
    h.edits.toggle('a')
    h.edits.close()
    h.edits.toggle('b')
    h.edits.toggle('a')
    h.edits.close()
    expect(h.edits.view()).toEqual(['b'])
    expect(h.writes).toHaveLength(1)
    h.writes[0].resolve()
    await h.settle()
    expect(h.writes.map((w) => w.delta)).toEqual([
      { add: ['a'], remove: [] },
      { add: ['b'], remove: ['a'] }
    ])
  })

  it('leaves a review without touching the page that replaced it', async () => {
    const first = harness(['bug'])
    first.edits.toggle('docs')
    first.edits.dispose()
    first.edits.toggle('late')
    first.writes[0].reject()
    await first.settle()
    expect(first.writes).toHaveLength(1)
    expect(first.retries).toHaveLength(0)
    expect(first.saved).toHaveLength(0)
    // The same number in another repository is a separate owner with its own confirmed labels.
    const second = harness(['ui'])
    expect(second.edits.view()).toEqual(['ui'])
    expect(second.writes).toHaveLength(0)
  })

  it('replaces a GitLab scoped label with another value of the same scope', () => {
    const h = harness(['priority::high', 'bug'], true)
    h.edits.toggle('priority::low')
    h.edits.close()
    expect(h.edits.view()).toEqual(['bug', 'priority::low'])
    expect(h.writes[0].delta).toEqual({ add: ['priority::low'], remove: ['priority::high'] })
    expect(gitLabLabelScope('a::b::c')).toBe('a::b')
    expect(gitLabLabelScope('::x')).toBeNull()
    expect(gitLabLabelScope('x::')).toBeNull()
  })

  it('stays live when StrictMode disposes and mounts the same instance', async () => {
    const h = harness([])
    h.edits.dispose()
    h.edits.mount()
    h.edits.toggle('docs')
    h.edits.close()
    h.writes[0].resolve()
    await h.settle()
    expect(h.saved).toEqual([['docs']])
  })

  it('does not let a Retry override a newer choice for the same label', async () => {
    const h = harness([])
    h.edits.toggle('docs')
    h.edits.close()
    h.writes[0].reject()
    await h.settle()
    h.edits.toggle('docs')
    h.edits.close()
    h.writes[1].resolve()
    await h.settle()
    h.edits.toggle('docs')
    h.edits.close()
    h.writes[2].resolve()
    await h.settle()
    expect(h.edits.view()).toEqual([])
    h.retries[0]()
    expect(h.writes).toHaveLength(3)
    expect(h.edits.view()).toEqual([])
  })

  it('hands the error code of a refused write to the owner so refusals are told apart', async () => {
    const failures: unknown[] = []
    const edits = new PullRequestLabelEdits([], {
      scoped: false,
      write: async () => {
        throw Object.assign(new Error('denied'), { errorCode: 'github.issuePermissionDenied' })
      },
      schedule: () => () => {},
      onChange: () => {},
      onSaved: () => {},
      onFailed: (_retry, failure) => failures.push(failure)
    })
    edits.toggle('docs')
    edits.close()
    await new Promise((r) => setTimeout(r, 0))
    expect(failures).toEqual([{ message: 'denied', errorCode: 'github.issuePermissionDenied' }])
  })
})
