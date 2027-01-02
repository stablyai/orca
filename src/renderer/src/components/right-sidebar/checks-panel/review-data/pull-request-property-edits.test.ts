import { describe, expect, it } from 'vitest'
import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import { gitLabLabelRules, labelRules } from './pull-request-label-edits'
import { propertyEditsFor } from './pull-request-property-edits'

const label = (name: string): HostedReviewLabel => ({ name, color: 'ededed' })

let reviews = 0

const editsFor = (...names: string[]) => editsWith(labelRules, ...names)

function editsWith(rules: typeof labelRules, ...names: string[]) {
  const writes: {
    changes: { add: string[]; remove: string[] }
    land: () => Promise<void>
    refuse: () => Promise<void>
  }[] = []
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
  const saves: string[][] = []
  const retries: ((() => void) | null)[] = []
  const reviewKey = `review-${++reviews}`
  const openRow = () => {
    const edits = propertyEditsFor(reviewKey, names.map(label), rules, {
      save: (changes) =>
        new Promise<void>((resolve, reject) => {
          writes.push({
            changes: {
              add: changes.add.map(({ name }) => name),
              remove: changes.remove.map(({ name }) => name)
            },
            land: () => (resolve(), settled()),
            refuse: () => (reject(new Error('Refused')), settled())
          })
        }),
      onSaved: (saved) => saves.push(saved.map(({ name }) => name)),
      onFailed: (_failure, retry) => retries.push(retry)
    })
    return { edits, leave: edits.subscribe(() => {}) }
  }
  const { edits, leave } = openRow()
  const shown = (): string[] => edits.getSnapshot().items.map(({ name }) => name)
  return { edits, leave, openRow, writes, saves, retries, shown }
}

describe('PullRequestPropertyEdits', () => {
  it('holds picks made during a save, then sends them together', async () => {
    const { edits, writes, shown } = editsFor('bug')
    edits.toggle(label('docs'))
    edits.toggle(label('ui'))
    edits.toggle(label('bug'))
    edits.toggle(label('docs'))
    // A read that started before the save must not hide the picks.
    edits.rebase([label('bug')])
    expect(shown()).toEqual(['ui'])
    expect(writes.map((write) => write.changes)).toEqual([{ add: ['docs'], remove: [] }])

    await writes[0].land()
    expect(writes[1].changes).toEqual({ add: ['ui'], remove: ['bug', 'docs'] })
    await writes[1].land()
    expect(shown()).toEqual(['ui'])
    expect(writes).toHaveLength(2)
  })

  it('retries only refused picks that nothing newer replaced', async () => {
    const { edits, writes, retries, shown } = editsFor()
    edits.toggle(label('docs'))
    edits.toggle(label('docs'))
    edits.toggle(label('ui'))
    await writes[0].refuse()
    expect(retries).toEqual([null])
    await writes[1].refuse()
    expect(shown()).toEqual([])

    retries[1]?.()
    expect(writes[2].changes).toEqual({ add: ['ui'], remove: ['docs'] })
    await writes[2].refuse()
    // Sent even though the list looks right: the list can come from a save, not from the provider.
    edits.rebase([label('ui')])
    retries[2]?.()
    expect(writes[3]?.changes).toEqual({ add: ['ui'], remove: ['docs'] })
    expect(shown()).toEqual(['ui'])
  })

  it('still sends an unpick when the pick before it failed but may have landed', async () => {
    const { edits, writes, shown } = editsFor()
    edits.toggle(label('docs'))
    edits.toggle(label('docs'))
    await writes[0].refuse()
    expect(writes[1]?.changes).toEqual({ add: [], remove: ['docs'] })
    await writes[1].land()
    edits.rebase([])
    expect(shown()).toEqual([])
    expect(writes).toHaveLength(2)
  })

  it('leaves newer picks alone when an older Retry is clicked', async () => {
    const { edits, writes, retries, shown } = editsFor()
    edits.toggle(label('docs'))
    await writes[0].refuse()
    edits.toggle(label('docs'))
    await writes[1].land()
    edits.toggle(label('docs'))
    await writes[2].land()
    retries[0]?.()
    expect(shown()).toEqual([])
    expect(writes).toHaveLength(3)

    const scoped = editsWith(gitLabLabelRules)
    scoped.edits.toggle(label('priority::low'))
    await scoped.writes[0].refuse()
    scoped.edits.toggle(label('priority::high'))
    await scoped.writes[1].land()
    scoped.retries[0]?.()
    expect(scoped.shown()).toEqual(['priority::high'])
    expect(scoped.writes).toHaveLength(2)
  })

  it('retries a refused removal after another label of its scope was added', async () => {
    const { edits, writes, retries, shown } = editsWith(gitLabLabelRules, 'priority::low')
    edits.toggle(label('priority::low'))
    edits.toggle(label('priority::high'))
    await writes[0].refuse()
    await writes[1].land()
    retries[0]?.()
    expect(writes[2]?.changes).toEqual({ add: [], remove: ['priority::low'] })
    await writes[2].land()
    expect(shown()).toEqual(['priority::high'])
  })

  it('retries a refused removal after another save landed, or the row was reopened', async () => {
    for (const reopened of [false, true]) {
      const { edits, leave, openRow, writes, retries } = editsFor()
      edits.toggle(label('docs'))
      edits.toggle(label('docs'))
      // The add may have landed, so `docs` can still be on the review.
      await writes[0].refuse()
      await writes[1].refuse()
      if (reopened) {
        leave()
        openRow()
      } else {
        edits.toggle(label('ui'))
        await writes[2].land()
        edits.rebase([label('ui')])
      }
      retries[1]?.()
      expect(writes.at(-1)?.changes).toEqual({ add: [], remove: ['docs'] })
      expect(writes).toHaveLength(reopened ? 3 : 4)
    }
  })

  it('sends a label picked again after the others of its scope', async () => {
    const { edits, writes } = editsWith(gitLabLabelRules, 'priority::low')
    edits.toggle(label('docs'))
    edits.toggle(label('priority::low'))
    edits.toggle(label('priority::high'))
    edits.toggle(label('priority::low'))
    await writes[0].land()
    expect(writes[1].changes).toEqual({ add: ['priority::high', 'priority::low'], remove: [] })
  })

  it('keeps one writer when the row leaves and returns during a save', async () => {
    const { edits, leave, openRow, writes, saves, shown } = editsFor('bug')
    edits.toggle(label('enhancement'))
    leave()
    const returned = openRow()
    expect(returned.edits.getSnapshot()).toMatchObject({ saving: true })
    returned.edits.toggle(label('blocked'))
    expect(shown()).toEqual(['bug', 'enhancement', 'blocked'])
    expect(writes.map((write) => write.changes)).toEqual([{ add: ['enhancement'], remove: [] }])

    await writes[0].land()
    expect(writes[1].changes).toEqual({ add: ['blocked'], remove: [] })
    returned.leave()
    await writes[1].land()
    expect(saves).toEqual([
      ['bug', 'enhancement'],
      ['bug', 'enhancement', 'blocked']
    ])
    expect(writes).toHaveLength(2)
    // Once a read has both labels and nothing is on screen or unsaved, the edits are let go.
    edits.rebase(['bug', 'enhancement', 'blocked'].map(label))
    expect(openRow().edits).not.toBe(edits)
  })

  it('sends a late Retry through the edits now on screen', async () => {
    const { edits, leave, openRow, writes, retries } = editsFor('bug')
    edits.toggle(label('docs'))
    leave()
    await writes[0].refuse()
    const returned = openRow()
    expect(returned.edits).not.toBe(edits)
    returned.edits.toggle(label('ui'))
    retries[0]?.()
    expect(returned.edits.getSnapshot().items.map(({ name }) => name)).toEqual([
      'bug',
      'ui',
      'docs'
    ])
    expect(writes).toHaveLength(2)
    await writes[1].land()
    expect(writes[2].changes).toEqual({ add: ['docs'], remove: [] })
  })

  it('shares one writer between two views opened together', () => {
    const rules = labelRules
    const owner = {
      save: () => new Promise<void>(() => {}),
      onSaved: () => {},
      onFailed: () => {}
    }
    const first = propertyEditsFor('two-views', [], rules, owner)
    expect(propertyEditsFor('two-views', [], rules, owner)).toBe(first)
  })
})
