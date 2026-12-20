import { afterEach, describe, expect, it } from 'vitest'
import { parsePluginDeclarativeRender } from '../../src/shared/plugins/declarative/plugin-declarative-messages.ts'
import { installOrcaDeclarativeRuntime } from '../../src/shared/plugins/declarative/runtime/orca-module.ts'
import * as panel from '../../resources/plugins/launch/quibo.quibo-factory/src/workflows-panel.tsx'

const workflow = {
  name: 'Synthetic flow',
  steps: [{ name: 'Build', needsApproval: false }],
  runner: { kind: 'any' },
  requiredSecrets: []
}

let runtime
afterEach(() => runtime?.dispose())

function boot(saved) {
  const requests = []
  let rendered
  runtime = installOrcaDeclarativeRuntime({
    bridge: {
      plugin: {
        request: async (name, input) => {
          requests.push([name, input])
          if (name === 'workflowSave') {
            saved = { ...saved, disabled: input.workflow.disabled }
            return { error: null }
          }
          return { organisation: 'engine.test', workflows: [saved], machines: [], error: null }
        },
        on: () => ({ dispose: () => undefined })
      }
    },
    post: (event, payload) => {
      if (event === 'ui.render') {
        rendered = { ...payload, tree: parsePluginDeclarativeRender(payload).tree }
      }
    }
  })
  runtime.boot(panel)
  const nodes = (node = rendered.tree) =>
    typeof node === 'object' && node
      ? [node, ...(node.children ?? []).flatMap((child) => nodes(child))]
      : []
  const find = async (match) => {
    for (let turn = 0; turn < 100; turn += 1) {
      const found = rendered && nodes().find(match)
      if (found) {
        return found
      }
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    throw new Error('not rendered')
  }
  const fire = (node, event, ...args) =>
    runtime.dispatchEvent({
      document: rendered.document,
      revision: rendered.revision,
      callback: node.props[event].$callback,
      args
    })
  return { requests, find, fire, nodes }
}

const button = (label) => (node) =>
  node.type === 'Button' && JSON.stringify(node).includes(`"${label}"`)

describe('workflow disable switch', () => {
  it('saves the flag and badges the disabled workflow', async () => {
    const { requests, find, fire, nodes } = boot(workflow)
    fire(await find(button('Edit')), 'onPress')
    await find((node) => node.type === 'Switch')
    // The workflow-wide switch comes after the per-step approval switches.
    const toggle = nodes().findLast((node) => node.type === 'Switch')
    expect(toggle.props.checked).toBe(false)
    fire(toggle, 'onChange', true)
    await find((node) => node.type === 'Switch' && node.props.checked === true)
    fire(await find(button('Save')), 'onPress')
    await find((node) => node.type === 'Badge')
    const save = requests.find(([name]) => name === 'workflowSave')
    expect(save[1].workflow.disabled).toBe(true)
    expect(nodes().filter((node) => node.type === 'Badge')).toHaveLength(1)
  })

  it('shows no badge for an enabled workflow', async () => {
    const { find, nodes } = boot(workflow)
    await find(button('Edit'))
    expect(nodes().filter((node) => node.type === 'Badge')).toHaveLength(0)
  })
})
