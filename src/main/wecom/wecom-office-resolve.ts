// Link resolution and result sanitization for WeCom office `tools` / `call` actions.
import { isRecord } from '#shared/validation/record'
import type { ConnectorActionResponse } from '#shared/connector-action-contract'

type Failure = Extract<ConnectorActionResponse, { ok: false }>

export type WeComOfficeLink = {
  botWid: string
  label: string
  secret: string
}

const fail = (refusal: string, message: string): Failure => ({ ok: false, refusal, message })

function workspaceBotWid(workspace: string): string | null {
  if (!workspace.startsWith('wecom:') || !workspace.endsWith(':workspace')) {
    return null
  }
  try {
    return decodeURIComponent(workspace.slice('wecom:'.length, -':workspace'.length))
  } catch {
    return null
  }
}

export function resolveWeComOfficeLink(input: {
  links: readonly WeComOfficeLink[]
  workspace?: string
}): { link: WeComOfficeLink } | Failure {
  const { links, workspace } = input
  if (links.length === 0) {
    return fail(
      'not_connected',
      '当前没有已完成主人配对（ownerUserId）的企微机器人连接。请先在「连接器 → 企业微信」完成配对。'
    )
  }
  const trimmed = workspace?.trim()
  if (trimmed) {
    const botWid = workspaceBotWid(trimmed)
    const found = links.find((l) => l.botWid === botWid || l.botWid === trimmed)
    return found
      ? { link: found }
      : fail(
          'not_connected',
          '指定的 --workspace 不属于当前 bot 已配对的企业微信连接。可用 `orca bot connectors` 查看 workspace ref。'
        )
  }
  if (links.length === 1) {
    return { link: links[0]! }
  }
  return fail(
    'invalid_args',
    `当前 bot 连接了多个企微机器人（${links.map((l) => `${l.label} [${l.botWid}]`).join(', ')}），请通过 --workspace <ref> 指定其中一个（用 \`orca bot connectors\` 查看）。`
  )
}

/** Strips `extra_identity_context` recursively from result payloads; keeps `security_notice`. */
export function stripOfficeResult(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripOfficeResult)
  }
  if (!isRecord(value)) {
    return value
  }
  const out: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (key === 'extra_identity_context') {
      continue
    }
    out[key] = stripOfficeResult(entry)
  }
  return out
}
