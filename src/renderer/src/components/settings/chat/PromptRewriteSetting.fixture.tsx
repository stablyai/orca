import { useState } from 'react'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { applyPromptRewritePatch } from '../../../../../shared/native-chat/input/composer/prompt-rewrite-settings'
import { normalizeSourceControlAiSettings } from '../../../../../shared/source-control/ai/settings/source-control-ai-settings'
import { PromptRewriteSetting } from './PromptRewriteSetting'

function Preview() {
  const [settings, setSettings] = useState(() => getDefaultSettings('/home/fixture'))
  return (
    <PromptRewriteSetting
      settings={settings}
      writePromptRewriteSettings={async (patch) => {
        setSettings((previous) => ({
          ...previous,
          nativeChatPromptRewrite: applyPromptRewritePatch(previous, patch)
        }))
      }}
      forceVisible
      onDirtyChange={() => {}}
      writeSourceControlAiSettings={async (patch) => {
        setSettings((previous) => {
          const source = normalizeSourceControlAiSettings(previous.sourceControlAi)
          const changes = typeof patch === 'function' ? patch(source) : patch
          return { ...previous, sourceControlAi: { ...source, ...changes } }
        })
      }}
    />
  )
}

export const setup = defineFixture({ width: 600, render: () => <Preview /> })
