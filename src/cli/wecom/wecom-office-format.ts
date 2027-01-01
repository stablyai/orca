// Human-readable formatting for `orca wecom tools` and `orca wecom call`.
import { isRecord } from '#shared/validation/record'

function printJsonBlock(value: unknown, indent = '  '): string {
  const lines = JSON.stringify(value, null, 2)?.split('\n') ?? []
  return lines.map((line) => `${indent}${line}`).join('\n')
}

export function formatWeComToolsResult(result: Record<string, unknown>): string {
  const out: string[] = []
  if (typeof result.service === 'string') {
    out.push(
      `Service: ${result.service}${result.description ? ` — ${String(result.description)}` : ''}`
    )
    const methods = Array.isArray(result.methods) ? result.methods : []
    for (const item of methods) {
      if (!isRecord(item)) {
        continue
      }
      out.push(`\n${String(item.name)}  (${String(item.path)}, ${String(item.httpMethod)})`)
      if (item.description) {
        out.push(`  ${String(item.description)}`)
      }
      out.push(`  inputSchema:\n${printJsonBlock(item.inputSchema)}`)
    }
  } else if (Array.isArray(result.services)) {
    for (const entry of result.services) {
      if (!isRecord(entry)) {
        continue
      }
      if (entry.available === false) {
        out.push(`- ${String(entry.service)}: 未授权或不可用 (${String(entry.reason ?? '')})`)
        continue
      }
      out.push(
        `\n${String(entry.service)}${entry.description ? ` — ${String(entry.description)}` : ''}`
      )
      for (const method of Array.isArray(entry.methods) ? entry.methods : []) {
        if (isRecord(method)) {
          out.push(`  ${String(method.path)}  — ${String(method.description ?? '')}`)
        }
      }
    }
  }
  if (result.note) {
    out.push('', String(result.note))
  }
  return out.join('\n') || 'No WeCom tools returned.'
}

export function formatWeComCallResult(result: Record<string, unknown>): string {
  const path = typeof result.path === 'string' ? result.path : ''
  const header = path ? `OK ${path}` : 'OK'
  return `${header}\n${printJsonBlock(result.data ?? result, '')}`
}
