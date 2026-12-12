import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import {
  claudeGatewayBaseUrl,
  customGatewayProblem,
  hasCodexGatewayArgs,
  withClaudeGatewayEnv,
  withCodexGatewayArgs,
  type CustomGateway
} from '../../../../../../shared/custom-gateway/custom-gateway'
import { getTuiAgentDefaultArgs } from '../../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { hasTypedAgentPermission } from '../../../../../../shared/agent-launch/permissions/tui-agent-permission-choice'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { SettingsGroup } from '../../section-layout/SettingsGroup'

type Props = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
}

export function CustomGatewaySection({ settings, updateSettings }: Props): React.JSX.Element {
  const [gateway, setGateway] = useState<CustomGateway | null>(null)
  const [apiKey, setApiKey] = useState('')

  useEffect(() => {
    window.api.customGateway
      .get()
      .then(setGateway)
      .catch((error) => toast.error(errorMessage(error)))
  }, [])

  const codexArgs =
    settings.agentDefaultArgs?.codex ??
    (hasTypedAgentPermission(settings) ? '' : getTuiAgentDefaultArgs('codex'))
  const claudeEnv = settings.agentDefaultEnv?.claude ?? {}
  const codexOn = hasCodexGatewayArgs(codexArgs)
  const claudeOn =
    gateway !== null && claudeEnv.ANTHROPIC_BASE_URL === claudeGatewayBaseUrl(gateway.baseURL)

  // Only the agent being changed is written, so the other keeps the user's own settings.
  const apply = (next: CustomGateway, change: { claude?: boolean; codex?: boolean }): void => {
    void updateSettings({
      ...(change.claude === undefined
        ? {}
        : {
            agentDefaultEnv: {
              ...settings.agentDefaultEnv,
              claude: withClaudeGatewayEnv(claudeEnv, next, change.claude)
            }
          }),
      ...(change.codex === undefined
        ? {}
        : {
            agentDefaultArgs: {
              ...settings.agentDefaultArgs,
              codex: withCodexGatewayArgs(codexArgs, next, change.codex)
            }
          })
    })
  }

  const save = async (): Promise<void> => {
    if (!gateway) {
      return
    }
    try {
      const saved = await window.api.customGateway.save({
        providerId: gateway.providerId,
        baseURL: gateway.baseURL,
        defaultModel: gateway.defaultModel,
        ...(apiKey ? { apiKey } : {})
      })
      setGateway(saved)
      setApiKey('')
      // Agents already switched on follow the new address and model.
      apply(saved, {
        ...(claudeOn ? { claude: true } : {}),
        ...(codexOn ? { codex: true } : {})
      })
      toast.success('Custom provider saved')
    } catch (error) {
      toast.error(errorMessage(error))
    }
  }

  const toggle = (label: string, on: boolean, change: () => void): React.JSX.Element => (
    <div className="flex items-center justify-between gap-2">
      <span className="text-sm">{label}</span>
      <Button variant={on ? 'default' : 'outline'} size="xs" onClick={change}>
        {on ? 'On' : 'Off'}
      </Button>
    </div>
  )

  return (
    <div id="accounts-custom-gateway" className="scroll-mt-6">
      <SettingsGroup
        title={<span>{gateway?.name ?? 'Custom provider'}</span>}
        description="The default provider from your OpenCode config, shared with other agents."
      >
        {!gateway ? (
          <p className="py-3 text-xs text-muted-foreground">
            No provider with a base URL was found in ~/.config/opencode.
          </p>
        ) : (
          <div className="space-y-3 py-3">
            <Label>Base URL</Label>
            <Input
              value={gateway.baseURL}
              spellCheck={false}
              onChange={(event) => setGateway({ ...gateway, baseURL: event.target.value })}
            />
            <Label>API key</Label>
            <Input
              type="password"
              value={apiKey}
              placeholder={gateway.hasApiKey ? 'Saved. Type to replace.' : 'Not set'}
              onChange={(event) => setApiKey(event.target.value)}
            />
            <Label>Default model</Label>
            <select
              className="w-full rounded-md border border-input bg-background px-2 py-1 text-sm"
              value={gateway.defaultModel}
              onChange={(event) => setGateway({ ...gateway, defaultModel: event.target.value })}
            >
              {gateway.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
            <Button size="xs" onClick={() => void save()}>
              Save
            </Button>
            <p className="text-xs text-muted-foreground">
              OpenCode always uses this provider. New Claude Code and Codex sessions use it when on.
            </p>
            {toggle('Claude Code', claudeOn, () => {
              const problem = customGatewayProblem(gateway)
              return problem ? void toast.error(problem) : apply(gateway, { claude: !claudeOn })
            })}
            {toggle('Codex', codexOn, () => {
              const problem = customGatewayProblem(gateway)
              return problem ? void toast.error(problem) : apply(gateway, { codex: !codexOn })
            })}
          </div>
        )}
      </SettingsGroup>
    </div>
  )
}
