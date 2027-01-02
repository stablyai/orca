import { describe, expect, it } from 'vitest'
import type { SessionConfigOption } from '../generated/acp-protocol.generated'
import { acpModelMenuModels } from '../options/acp-model-menu'
import { CODEBUDDY_ACP_DIALECT } from './codebuddy-dialect'

describe('CODEBUDDY_ACP_DIALECT.normalizeModels', () => {
  it('unifies -paid fallback labels and credit multiplier descriptions', () => {
    const models = CODEBUDDY_ACP_DIALECT.normalizeModels?.([
      { id: 'hy4.1-flash', label: 'Hy4.1 flash', description: 'x0.00 credits' },
      { id: 'hy4.1-flash-paid', label: 'Hy4.1 flash', description: 'x0.03 credits' },
      { id: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash', description: 'x0.11 credits' },
      { id: 'deepseek-v4.1-flash-paid', label: 'Deepseek-V4.1-Flash', description: 'x0.11' },
      { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash', description: 'x0.08 credits' },
      { id: 'glm-5.3-flash-paid', label: 'GLM-5.3-Flash', description: 'x0.08' },
      { id: 'orphan-paid', label: 'Orphan Model', description: 'x0.5' },
      { id: 'regular-model', label: 'Regular Model', description: 'x1.0' }
    ])

    expect(models).toEqual([
      { id: 'hy4.1-flash', label: 'Hy4.1 flash', description: 'x0.00 credits' },
      { id: 'hy4.1-flash-paid', label: 'Hy4.1 flash (Paid fallback)', description: 'x0.03 credits' },
      { id: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash', description: 'x0.11 credits' },
      {
        id: 'deepseek-v4.1-flash-paid',
        label: 'DeepSeek-V4.1-Flash (Paid fallback)',
        description: 'x0.11 credits'
      },
      { id: 'glm-5.3-flash', label: 'GLM-5.3-Flash', description: 'x0.08 credits' },
      {
        id: 'glm-5.3-flash-paid',
        label: 'GLM-5.3-Flash (Paid fallback)',
        description: 'x0.08 credits'
      },
      { id: 'orphan-paid', label: 'Orphan Model', description: 'x0.5 credits' },
      { id: 'regular-model', label: 'Regular Model', description: 'x1.0 credits' }
    ])
  })

  it('applies normalization inside acpModelMenuModels', () => {
    const modelOption: Extract<SessionConfigOption, { type: 'select' }> = {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: 'deepseek-v4.1-flash',
      options: [
        { value: 'deepseek-v4.1-flash', name: 'DeepSeek-V4.1-Flash', description: 'x0.11 credits' },
        { value: 'deepseek-v4.1-flash-paid', name: 'Deepseek-V4.1-Flash', description: 'x0.11' }
      ]
    }
    const menu = acpModelMenuModels({
      dialect: CODEBUDDY_ACP_DIALECT,
      modelOption,
      effortOption: null,
      state: null,
      currentModel: 'deepseek-v4.1-flash'
    })
    expect(menu.map((m) => ({ id: m.id, label: m.label, description: m.description }))).toEqual([
      { id: 'deepseek-v4.1-flash', label: 'DeepSeek-V4.1-Flash', description: 'x0.11 credits' },
      {
        id: 'deepseek-v4.1-flash-paid',
        label: 'DeepSeek-V4.1-Flash (Paid fallback)',
        description: 'x0.11 credits'
      }
    ])
  })
})
