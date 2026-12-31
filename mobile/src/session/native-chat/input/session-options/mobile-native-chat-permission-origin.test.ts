import { describe, expect, it } from 'vitest'
import type { SessionOptionDescriptor } from '../../../../../../src/shared/native-chat/input/native-chat-session-options'
import type { Translate } from '../../../../i18n/mobile-i18n'
import { mobileSessionOptionSummaryValue } from './mobile-native-chat-session-option-labels'

const identityT: Translate = (_key, defaultValue, values) => {
  let result = defaultValue ?? _key
  if (values) {
    for (const [name, value] of Object.entries(values)) {
      result = result.replaceAll(`{{${name}}}`, String(value))
    }
  }
  return result
}

function makePermissionDescriptor(
  currentValue: string,
  permissionOrigin?: 'project' | 'folder'
): SessionOptionDescriptor {
  return {
    id: 'permissionMode',
    label: 'Permissions',
    category: 'mode',
    kind: {
      type: 'select',
      currentValue,
      settingsAgent: 'claude',
      ...(permissionOrigin ? { permissionOrigin } : {}),
      choices: [
        { value: 'ask', label: 'Ask for approval' },
        { value: 'full-access', label: 'Full access' }
      ]
    },
    valueSource: 'applied',
    transport: 'agent-session',
    settable: true
  }
}

describe('mobile permission origin summary formatting', () => {
  it('shows "(from project)" and "(from folder)" when permission is inherited from a scope override', () => {
    expect(
      mobileSessionOptionSummaryValue(makePermissionDescriptor('full-access', 'project'), identityT)
    ).toBe('Full access (from project)')

    expect(
      mobileSessionOptionSummaryValue(makePermissionDescriptor('full-access', 'folder'), identityT)
    ).toBe('Full access (from folder)')

    expect(
      mobileSessionOptionSummaryValue(makePermissionDescriptor('own', 'project'), identityT)
    ).toBe('Claude Code settings (from project)')

    expect(
      mobileSessionOptionSummaryValue(makePermissionDescriptor('full-access'), identityT)
    ).toBe('Full access')
  })
})
