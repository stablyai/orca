import { defineFixture } from '@/component-fixtures/component-fixture'
import { ContinueChatPicker } from './ContinueChatPicker'
const source = {
  id: 'web',
  repoId: 'web',
  path: '/sample/web',
  label: 'Web · main',
  branch: 'main'
}
const branch = {
  ...source,
  id: 'cart',
  path: '/sample/web-cart',
  label: 'Web · feature/cart',
  branch: 'feature/cart'
}
const api = { id: 'api', repoId: 'api', path: '/sample/api', label: 'API · main', branch: 'main' }
function Picker({ cross = false }: { cross?: boolean }) {
  return (
    <div className="space-y-4 bg-background p-5 text-foreground">
      <h2 className="font-semibold">Continue in…</h2>
      <ContinueChatPicker
        catalog={{ source, destinations: cross ? [api] : [branch, api], canCreate: true }}
        onCancel={() => {}}
        onContinue={async () => {}}
      />
    </div>
  )
}
export const moveTab = defineFixture({
  width: 420,
  render: () => <Picker />,
  interact: (frame) => frame.querySelector<HTMLButtonElement>('[role="checkbox"]')?.click()
})
export const existing = defineFixture({ width: 420, render: () => <Picker /> })
export const anotherProject = defineFixture({ width: 370, render: () => <Picker cross /> })
