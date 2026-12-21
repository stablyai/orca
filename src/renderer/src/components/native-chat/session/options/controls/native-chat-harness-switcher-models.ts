import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentSessionModelOption } from '../../../../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  qoderCnModelPairs,
  resolveQoderCnModelId
} from '../../../../../../../shared/agent-session/options/model-catalog/qoder-cn-models'
import type { SessionOptionSelectChoice } from '../../../../../../../shared/native-chat/input/native-chat-session-options'

export function liveHarnessModels(
  { agent, catalog }: AgentPickerEntry,
  choices: readonly SessionOptionSelectChoice[],
  selected: string | undefined,
  build: (choice: SessionOptionSelectChoice, current: boolean) => AgentSessionModelOption
): AgentSessionModelOption[] {
  const listed =
    agent === 'qoder-cn'
      ? choices.map((choice) => ({ id: choice.value, label: choice.label, choice }))
      : undefined
  const current = listed ? resolveQoderCnModelId(agent, listed, selected ?? null) : selected
  const toModel = (choice: SessionOptionSelectChoice) => build(choice, choice.value === current)
  if (catalog.origin === 'unknown') {
    return choices.map(toModel)
  }
  let models = catalog.models
  if (listed) {
    const matches = new Map(qoderCnModelPairs(models, listed))
    if (matches.size > 0) {
      models = models.map((model) => {
        const chat = matches.get(model)
        if (!chat) {
          return model
        }
        if (chat.id === current || (model.resolvedModel && model.resolvedModel !== chat.id)) {
          return { ...toModel(chat.choice), isDefault: model.isDefault }
        }
        // The running chat supplies the key. Other models keep their last observed menu.
        const { resolvedModel: _key, ...rest } = model
        return { ...rest, id: chat.id, label: chat.label }
      })
    }
  }
  const ids = new Set(models.map((row) => row.id))
  const extras = choices.filter(({ value }) => value && !ids.has(value)).map(toModel)
  return extras.length === 0 ? models : [...models, ...extras]
}
