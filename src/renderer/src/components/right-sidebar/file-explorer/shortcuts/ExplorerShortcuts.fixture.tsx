import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ShortcutList } from './ShortcutList'
import type { Shortcuts } from './shortcuts'

function Example() {
  const [state, setState] = useState<Shortcuts>({
    collapsed: false,
    selected: '',
    automatic: '/',
    groups: [
      {
        name: '',
        items: [
          { path: 'docs/product', directory: true },
          { path: 'docs/product/brief.md', directory: false }
        ]
      },
      { name: 'Design', items: [{ path: 'archive/missing.md', directory: false }] }
    ]
  })
  return (
    <div className="h-96 bg-background">
      <ShortcutList
        project="Atlas"
        automatic={[
          {
            name: 'Atlas',
            items: [
              { path: 'repos/atlas-web', directory: true },
              { path: 'repos/atlas-api', directory: true },
              { path: 'notes/atlas', directory: true },
              { path: 'notes/atlas/pricing.md', directory: false }
            ]
          },
          { name: 'Orbit', items: [{ path: 'repos/orbit', directory: true }] }
        ]}
        state={state}
        save={(next) => {
          setState(next)
          return true
        }}
        activate={async (item) => !item.path.startsWith('archive/')}
      />
    </div>
  )
}
export const collections = defineFixture({ width: 300, render: () => <Example /> })
