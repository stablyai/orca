import { describe, expect, it } from 'vitest'
import { agentSessionTextAttachmentName } from './agent-session-attachments'

describe('agentSessionTextAttachmentName', () => {
  it('turns an untrusted chat title into one safe file name, never a path', () => {
    expect(agentSessionTextAttachmentName('../../.ssh/authorized_keys', 1, 'u')).toBe(
      'authorized_keys.md'
    )
    expect(agentSessionTextAttachmentName('C:\\Users\\me\\CON', 1, 'u')).toBe('_CON.md')
    expect(agentSessionTextAttachmentName('Fix: "flaky" test?', 1, 'u')).toBe(
      'Fix_ _flaky_ test_.md'
    )
  })

  it('keeps the pasted-text name when there is no title', () => {
    expect(agentSessionTextAttachmentName('  ', 7, 'id')).toBe('orca-paste-7-id.txt')
    expect(agentSessionTextAttachmentName(42, 7, 'id')).toBe('orca-paste-7-id.txt')
  })
})
