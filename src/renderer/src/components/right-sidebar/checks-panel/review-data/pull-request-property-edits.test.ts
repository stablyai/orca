import { describe, expect, it } from 'vitest'
import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import { labelRules } from './pull-request-label-edits'
import { propertyEditsFor } from './pull-request-property-edits'

const label = (name: string): HostedReviewLabel => ({ name, color: 'ededed' })

let reviews = 0

function editsFor(...names: string[]) {
  const writes: {
    changes: { add: string[]; remove: string[] }
    land: () => Promise<void>
    refuse: () => Promise<void>
  }[] = []
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
  const saves: string[][] = []
  const failuresShown: boolean[] = []
  const reviewKey = `review-${++reviews}`
  const openRow = () => {
    const edits = propertyEditsFor(reviewKey, names.map(label), labelRules, {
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
      onFailed: (_error, shown) => failuresShown.push(shown),
      errorText: () => 'Refused'
    })
    return { edits, leave: edits.subscribe(() => {}) }
  }
  const { edits, leave } = openRow()
  const shown = (): string[] => edits.getSnapshot().items.map(({ name }) => name)
  return { edits, leave, openRow, writes, saves, failuresShown, shown }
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
    const { edits, writes, shown } = editsFor()
    edits.toggle(label('docs'))
    edits.toggle(label('docs'))
    edits.toggle(label('ui'))
    await writes[0].refuse()
    expect(edits.getSnapshot().error).toBeNull()
    await writes[1].refuse()
    expect(shown()).toEqual([])
    expect(edits.getSnapshot().error).toBe('Refused')

    edits.retry()
    expect(writes[2].changes).toEqual({ add: ['ui'], remove: [] })
    await writes[2].refuse()
    // The refused save had landed after all.
    edits.rebase([label('ui')])
    expect(edits.getSnapshot().error).toBeNull()
    expect(shown()).toEqual(['ui'])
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
    // Nothing is on screen or unsaved, so the review's edits were let go.
    expect(openRow().edits).not.toBe(edits)
  })

  it('keeps a pick refused while the row was away until it is retried', async () => {
    const { edits, leave, openRow, writes, failuresShown } = editsFor('bug')
    edits.toggle(label('docs'))
    leave()
    await writes[0].refuse()
    const returned = openRow()
    expect(returned.edits.getSnapshot().error).toBe('Refused')
    returned.edits.retry()
    returned.leave()
    const again = openRow()
    await writes[1].refuse()
    expect(failuresShown).toEqual([false, true])
    again.edits.retry()
    await writes[2].land()
    again.leave()
    expect(openRow().edits).not.toBe(edits)
  })
})
