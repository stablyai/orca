import { useState } from 'react'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ShortcutList } from './ShortcutList'
import type { Shortcuts } from './shortcuts'

function Example() {
  const [state, setState] = useState<Shortcuts>({
    collapsed: false,
    selected: '',
    automatic: 'OpenYards',
    groups: [
      {
        name: '',
        items: [
          { path: 'docs/product', directory: true },
          { path: 'docs/product/brief.md', directory: false }
        ]
      },
      { name: '设计资料', items: [{ path: 'archive/missing.md', directory: false }] }
    ]
  })
  return (
    <div className="h-96 bg-background">
      <ShortcutList
        automatic={[
          {
            name: 'OpenYards',
            items: [
              { path: 'notes/openyards', directory: true },
              { path: 'repos/oy-front', directory: true }
            ]
          }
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
