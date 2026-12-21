import { defineFixture } from '../../component-fixtures/component-fixture'
import { setRendererUiLanguage } from '../../i18n/i18n'
import { MemoryPanel } from './Persistant'
import { bootstrapHistory } from './history-index'
import { observe } from './observe'
import { readBook } from './memory'
import { ShortcutList } from '../right-sidebar/file-explorer/shortcuts/ShortcutList'

function Automatic() {
  const data = readBook(null)
  bootstrapHistory(data, ['OY开发', '分支 · OY商业化', 'Persistant'])
  observe(
    data,
    'demo',
    'OY开发',
    [
      '我们先聊聊 OY 研发，必须保持向后兼容',
      '现在聊聊 OY 商业化，定价卡片只改布局，套餐权益保持原样。'
    ].map((text, i) => ({
      role: 'user',
      source: 'transcript',
      blocks: [{ type: 'text', text }],
      id: String(i),
      timestamp: Date.UTC(2026, 11, 20, 10, i)
    })),
    [],
    false
  )
  const work = data.items.find((w) => w.id === data.sessions[0]?.current)
  return (
    <div className="flex items-start gap-3 bg-muted p-3">
      <div className="w-96 rounded-lg bg-background p-3">
        <MemoryPanel
          data={data}
          name="demo"
          session="demo"
          message={null}
          append={() => false}
          close={() => {}}
          commit={() => false}
        />
      </div>
      <div className="h-96 w-80 rounded-lg bg-background p-2">
        <ShortcutList
          project={work?.project}
          state={{ selected: '', groups: [{ name: '', items: [] }], collapsed: false }}
          automatic={[
            { name: 'Persistant', items: [] },
            {
              name: 'OpenYards',
              items: [
                { path: 'repos/openyards-front', directory: true },
                { path: 'notes/openyards', directory: true },
                { path: 'prototype/oy-pricing', directory: true }
              ]
            }
          ]}
          activate={async () => true}
          save={() => false}
        />
      </div>
    </div>
  )
}
export const chinese = defineFixture({
  width: 740,
  render: () => <Automatic />,
  interact: async (frame) => {
    await setRendererUiLanguage('zh')
    await new Promise((r) => setTimeout(r, 250))
    if (
      !frame.textContent?.includes('商业化') ||
      !frame.textContent.includes('套餐权益') ||
      frame.textContent.includes('向后兼容') ||
      !frame.textContent.includes('openyards-front')
    ) {
      throw new Error('work isolation or file routing failed')
    }
  }
})
