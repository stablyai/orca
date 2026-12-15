import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { DSH_LAUNCH_OPTION_CATALOG } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-dsh'
import { structuredAgentSessionFirstFrameOptionState } from '../../../shared/agent-session/options/view/structured-agent-session-first-frame'
import {
  structuredAgentSessionMessageSendControl,
  structuredAgentSessionShownSnapshot
} from '../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { createAgentModelCatalogService } from './agent-model-catalog-service'
import { AgentModelCatalogStore } from './agent-model-catalog-store'
import {
  agentReadsProjectModelConfig,
  workspaceMayOverrideDefaultModel
} from './agent-project-model-override'

it.each(['none', 'project', 'home', 'chat in home'])(
  'keeps the DSH default display-only when safe (.env: %s)',
  async (layer) => {
    const home = await mkdtemp(join(tmpdir(), 'dsh-default-'))
    onTestFinished(() => rm(home, { recursive: true, force: true }))
    vi.stubEnv('HOME', home)
    vi.stubEnv('USERPROFILE', home)
    onTestFinished(() => {
      vi.unstubAllEnvs()
    })
    const workspacePath = layer === 'chat in home' ? home : join(home, 'project')
    await mkdir(workspacePath, { recursive: true })
    const model = '["invalley","gpt-6.2-sol"]'
    const accountHomePath = join(home, '.dsh')
    const service = createAgentModelCatalogService({
      store: new AgentModelCatalogStore(),
      getConversation: () => undefined,
      getRecord: () => undefined,
      drivesRecord: () => true,
      resolveAccountHome: async () => ({ variable: 'DSH_HOME', path: accountHomePath }),
      agentReadsProjectModelConfig,
      workspaceMayOverrideDefaultModel,
      probes: {
        dsh: async () => ({
          origin: 'probe',
          configured: { model, effort: 'high' },
          models: [
            { id: 'other', label: 'Other', isDefault: false, efforts: [] },
            {
              id: model,
              label: 'gpt-6.2-sol',
              isDefault: true,
              efforts: [
                { value: 'default', label: 'Default' },
                { value: 'high', label: 'High' }
              ]
            }
          ]
        })
      }
    })
    onTestFinished(() => service.stop())
    const account = await service.read({ agent: 'dsh', waitForListing: true })
    expect(account).toMatchObject({ listingNamesConfiguredModel: true })
    if (layer !== 'none') {
      await writeFile(join(layer === 'home' ? home : workspacePath, '.env'), 'MODEL=other')
    }
    expect(
      await workspaceMayOverrideDefaultModel({ agent: 'dsh', workspacePath, accountHomePath })
    ).toBe(layer !== 'none')
    const catalog = await service.prepareSaved({ agent: 'dsh', workspacePath })
    const view = structuredAgentSessionFirstFrameOptionState(
      'dsh',
      DSH_LAUNCH_OPTION_CATALOG,
      catalog,
      { newLaunch: true }
    )
    expect(structuredAgentSessionMessageSendControl(view, true)).toEqual({ selection: {} })
    const shown = structuredAgentSessionShownSnapshot(view)
    const current = shown.find((row) => row.id === 'model')
    if (layer !== 'none') {
      expect(current?.kind.currentValue).toBeUndefined()
      return
    }
    expect(current).toMatchObject({ valueSource: 'default', kind: { currentValue: model } })
    expect(shown.find((row) => row.id === 'effort')).toMatchObject({
      valueSource: 'default',
      kind: { currentValue: 'high' }
    })
  }
)
