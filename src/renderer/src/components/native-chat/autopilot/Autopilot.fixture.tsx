import { defineFixture } from '@/component-fixtures/component-fixture'
import { Settings } from './Autopilot'
import type { Choice } from './route'

const choices: Choice[] = [
  {
    agent: 'codex',
    key: 'a',
    model: 'planner',
    label: 'Codex · Planner',
    tier: 2,
    efforts: ['high']
  },
  { agent: 'codex', key: 'b', model: 'quick', label: 'Codex · Quick', tier: 0, efforts: ['low'] },
  {
    agent: 'antigravity',
    key: 'c',
    model: 'builder',
    label: 'Antigravity · Builder',
    tier: 1,
    efforts: ['medium']
  }
]
function scene(width: number) {
  return defineFixture({
    width,
    render: () => (
      <div className="grid gap-3 p-3 text-xs">
        <strong>Autopilot</strong>
        <Settings origin="codex" allowSwitch busy={false} choices={choices} submit={() => {}} />
      </div>
    ),
    interact: async (frame) => {
      const area = frame.querySelector('textarea')!
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        area,
        'Refactor the parser. Keep the public API and verify malformed input.'
      )
      area.dispatchEvent(new Event('input', { bubbles: true }))
      frame.querySelector<HTMLInputElement>('input[type=checkbox]')!.click()
      const fields = frame.querySelectorAll('select')
      for (const [index, value] of ['2', 'a', 'c', 'b'].entries()) {
        await Promise.resolve()
        fields[index].value = value
        fields[index].dispatchEvent(new Event('change', { bubbles: true }))
      }
    }
  })
}
export const narrow = scene(320)
export const desktop = scene(720)
export const compact = scene(390)
