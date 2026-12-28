import { describe, expect, it } from 'vitest'
import type { HostedReviewLabel } from '#shared/rpc-contract/source-control/hosted-review-params'
import { PullRequestLabelEdits, type LabelNameChanges } from './pull-request-label-edits'

const label = (name: string): HostedReviewLabel => ({ name, color: 'ededed' })

function editsFor(...names: string[]) {
  const writes: {
    changes: LabelNameChanges
    land: () => Promise<void>
    refuse: () => Promise<void>
  }[] = []
  const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))
  const edits = new PullRequestLabelEdits(names.map(label), {
    save: (changes) =>
      new Promise<void>((resolve, reject) => {
        writes.push({
          changes,
          land: () => (resolve(), settled()),
          refuse: () => (reject(new Error('Refused')), settled())
        })
      }),
    onSaved: () => {},
    onFailed: () => {},
    errorText: () => 'Refused'
  })
  const shown = (): string[] => edits.getSnapshot().labels.map(({ name }) => name)
  return { edits, writes, shown }
}

describe('PullRequestLabelEdits', () => {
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
})
