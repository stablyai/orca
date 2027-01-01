// Extra preamble line telling a bot how to use WeCom office capabilities via discovery.

export function wecomOfficePreambleLine(cli: string): string {
  return `- WeCom office (schedule/todo/mail/meeting/doc/sheet/smartsheet/disk/contact, subject to admin scopes in 智能机器人 → 可使用权限): run \`${cli} wecom tools --service calendar\` (or \`${cli} wecom tools\`) to list authorized methods and parameter schemas, then \`${cli} wecom call <path> --data '<JSON>'\`. These office verbs are not chat posts (no waking-thread guard); --json is the output flag. Unscoped services return a message telling your owner which permission to enable.`
}
