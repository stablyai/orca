export const FEISHU_DOMAIN = 'accounts.feishu.cn'
export const LARK_DOMAIN = 'accounts.larksuite.com'
export const APP_PRESET = {
  name: 'Orca Feishu',
  desc: 'Connect Feishu messages to an Orca bot'
} as const
export const TENANT_SCOPES = [
  'im:message',
  'im:message.p2p_msg:readonly',
  'im:message.group_at_msg:readonly',
  'im:message:send_as_bot',
  'im:resource',
  'im:message.reactions:write_only',
  'im:message.reactions:read'
] as const
export const TENANT_EVENTS = ['im.message.receive_v1'] as const
export const CLIENT_SECRET = /^[\x21-\x7e]{1,256}$/
