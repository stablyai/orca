import { TooltipProvider } from '@/components/ui/tooltip'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import type {
  SessionOptionsCliUpdate,
  SessionOptionSelectChoice
} from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatModelCombobox } from './NativeChatModelCombobox'

const claudeChoices: SessionOptionSelectChoice[] = [
  { value: 'claude-opus-5', label: 'Opus 5' },
  { value: 'claude-sonnet-5', label: 'Sonnet 5' },
  { value: 'claude-opus-4-8', label: 'Opus 4.8', legacy: true }
]
const codexChoices: SessionOptionSelectChoice[] = [
  { value: 'gpt-6.1-sol', label: 'GPT-6.1-Sol' },
  { value: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
  { value: 'gpt-6-sol', label: 'GPT-6-Sol', legacy: true }
]
const dshDeepseekGroup = { id: 'deepseek-account', label: 'DeepSeek Account' }
const dshArkGroup = { id: 'arkcli-agent-plan', label: 'Ark Agent Plan' }
const dshChoices: SessionOptionSelectChoice[] = [
  {
    value: JSON.stringify(['deepseek-account', 'deepseek-v4.1-flash']),
    label: 'DeepSeek-V4.1-Flash',
    group: dshDeepseekGroup
  },
  {
    value: JSON.stringify(['deepseek-account', 'deepseek-v4-pro']),
    label: 'DeepSeek-V4-Pro',
    group: dshDeepseekGroup
  },
  {
    value: JSON.stringify(['arkcli-agent-plan', 'gpt-6.2-sol']),
    label: 'gpt-6.2-sol',
    group: dshArkGroup
  },
  {
    value: JSON.stringify(['arkcli-agent-plan', 'gpt-6.2-astra']),
    label: 'gpt-6.2-astra',
    group: dshArkGroup
  },
  {
    value: JSON.stringify(['arkcli-agent-plan', 'kimi-k3.1-pro']),
    label: 'kimi-k3.1-pro',
    group: dshArkGroup
  }
]

const noop = () => {}
const claudeUpdate = (
  phase: SessionOptionsCliUpdate['phase'],
  runnable = true
): SessionOptionsCliUpdate => ({
  agent: 'claude',
  models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }],
  runnable,
  manual: runnable ? null : { command: 'brew upgrade --cask claude-code' },
  phase,
  start: noop,
  openFailure: noop
})
const codexUpdate = (
  phase: SessionOptionsCliUpdate['phase'],
  runnable = true
): SessionOptionsCliUpdate => ({
  agent: 'codex',
  models: [
    { id: 'gpt-6.2-sol', name: 'GPT-6.2-Sol', minVersion: '0.169.1' },
    { id: 'gpt-6.2-astra', name: 'GPT-6.2-Astra', minVersion: '0.169.1' }
  ],
  runnable,
  manual: runnable ? null : { command: 'npm install -g @openai/codex@latest' },
  phase,
  start: noop,
  openFailure: noop
})
const claudeHomebrewLag: SessionOptionsCliUpdate = {
  ...claudeUpdate('idle', false),
  models: [],
  manual: null,
  channelLag: {
    agent: 'claude',
    installedVersion: '2.1.275',
    channelLatestVersion: '2.1.275',
    models: [{ id: 'claude-opus-5-5', name: 'Opus 5.5', minVersion: '2.1.280' }],
    switchCommand: 'brew uninstall --cask claude-code && brew install --cask claude-code@latest'
  }
}

function picker(
  choices: SessionOptionSelectChoice[],
  cliUpdate?: SessionOptionsCliUpdate,
  interact?: (frame: HTMLElement) => Promise<void>
) {
  return defineFixture({
    width: 340,
    render: () => (
      <TooltipProvider>
        <div className="native-chat-appearance rounded-md border bg-popover p-1 text-popover-foreground">
          <NativeChatModelCombobox
            choices={choices}
            currentValue={choices[0].value}
            readOnly={false}
            readOnlyReason={null}
            busy={false}
            onSelect={noop}
            cliUpdate={cliUpdate}
          />
        </div>
      </TooltipProvider>
    ),
    ...(interact ? { interact } : {})
  })
}

async function typeSearch(frame: HTMLElement, query: string): Promise<void> {
  const input = frame.querySelector<HTMLInputElement>('[cmdk-input]')
  if (!input) {
    return
  }
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
  setter?.call(input, query)
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 50))
}

export const claudeTooOld = picker(claudeChoices, claudeUpdate('idle'))
export const claudeUpdating = picker(claudeChoices, claudeUpdate('running'))
export const claudeUpdateFailed = picker(claudeChoices, claudeUpdate('failed'))
export const claudeHomebrewCaskLag = picker(claudeChoices, claudeHomebrewLag)
export const codexTooOld = picker(codexChoices, codexUpdate('idle'))
export const codexUpdating = picker(codexChoices, codexUpdate('running'))
export const codexUpdateFailed = picker(codexChoices, codexUpdate('failed'))
export const codexManualUpdate = picker(codexChoices, codexUpdate('idle', false))
export const codexSearchMatchesUnavailable = picker(codexChoices, codexUpdate('idle'), (frame) =>
  typeSearch(frame, 'gpt-6.2-astra')
)
export const dshProviderGroups = picker(dshChoices)
export const dshProviderGroupsSearch = picker(dshChoices, undefined, (frame) =>
  typeSearch(frame, 'gpt')
)
