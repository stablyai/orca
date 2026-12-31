import { AgentWorkingSpinner } from '@/components/agent/status/AgentWorkingSpinner'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { NewAgentLoaderExperimentalSetting } from './NewAgentLoaderExperimentalSetting'

/** The row on the real store, over the loaders it switches. */
function LiveSetting(): React.JSX.Element | null {
  const settings = useAppStoreKey('settings')
  return settings ? (
    <div className="px-4">
      <NewAgentLoaderExperimentalSetting
        settings={settings}
        updateSettings={appStoreActions.updateSettings}
      />
      <div className="flex items-center gap-4 pb-4">
        {[7, 8, 10, 11, 12, 16].map((size) => (
          <AgentWorkingSpinner key={size} size={size} />
        ))}
      </div>
    </div>
  ) : null
}

const loaderCounts = (frame: HTMLElement): string =>
  [
    ['rings', '.agent-working-spinner'],
    ['braille', '.agent-working-braille-frames'],
    ['pulse', '.agent-working-pulse']
  ]
    .map(([name, selector]) => `${frame.querySelectorAll(selector!).length} ${name}`)
    .join(', ')

async function toggle(frame: HTMLElement, expected: string): Promise<void> {
  frame.querySelector<HTMLButtonElement>('[role="switch"]')?.click()
  await new Promise((resolve) => setTimeout(resolve, 200))
  if (loaderCounts(frame) !== expected) {
    throw new Error(`Expected ${expected}, saw ${loaderCounts(frame)}`)
  }
}

export const onByDefault = defineFixture({ width: 760, render: () => <LiveSetting /> })

export const switchedOff = defineFixture({
  width: 760,
  render: () => <LiveSetting />,
  interact: (frame) => toggle(frame, '6 rings, 0 braille, 0 pulse')
})

export const switchedOffAndOn = defineFixture({
  width: 760,
  render: () => <LiveSetting />,
  interact: async (frame) => {
    await toggle(frame, '6 rings, 0 braille, 0 pulse')
    await toggle(frame, '0 rings, 5 braille, 1 pulse')
  }
})
