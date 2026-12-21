import { defineFixture } from '../../component-fixtures/component-fixture'
import { MemoryPanel } from './Persistant'
import type { Book } from './memory'
import { useState } from 'react'

function Sample() {
  const [data, setData] = useState<Book>({
    items: [
      {
        id: 'one',
        project: 'Atlas',
        goal: 'Launch',
        stage: 'Review',
        result: 'Tests passed',
        next: 'Check mobile',
        tasks: '',
        evidence: '',
        learning: false,
        choices: []
      }
    ],
    notes: [
      {
        id: 'n',
        owner: 'Atlas',
        scope: 'project',
        withdrawn: false,
        history: [{ body: 'Check narrow layouts', source: 'Checklist', session: 'demo', at: 0 }]
      }
    ],
    sessions: [{ id: 'demo', current: 'one', round: '', excluded: [] }]
  })
  const [draft, setDraft] = useState('')
  return (
    <div className="p-3">
      <MemoryPanel
        session="demo"
        message={null}
        name="demo"
        data={data}
        commit={(fn) => {
          const next = structuredClone(data)
          fn(next)
          setData(next)
          return true
        }}
        append={(s) => {
          setDraft((d) => d + s)
          return true
        }}
        close={() => {}}
      />
      <p>{draft}</p>
    </div>
  )
}
export const panel = defineFixture({ width: 384, render: () => <Sample /> })
