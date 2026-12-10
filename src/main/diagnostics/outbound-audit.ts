import { channel } from 'node:diagnostics_channel'
import { ClientRequest } from 'node:http'
import type { App, Net } from 'electron'
import { appendFile } from 'node:fs/promises'
import { join } from 'node:path'

export function outboundAuditEnabled(): boolean {
  return (
    process.env.ORCA_AUDIT_OUTBOUND === '1' &&
    process.env.ORCA_BACKGROUND_LAUNCH === '1' &&
    Boolean(process.env.ORCA_E2E_USER_DATA_DIR)
  )
}

function writeAudit(event: object): void {
  const directory = process.env.ORCA_E2E_USER_DATA_DIR
  if (directory) {
    void appendFile(join(directory, 'outbound-audit.jsonl'), `${JSON.stringify(event)}\n`, {
      mode: 0o600
    }).catch((error: unknown) =>
      console.error('[outbound-audit] Could not write audit event:', error)
    )
  }
}

export function auditOutboundRequest(source: string, input: string | URL | Request): void {
  if (!outboundAuditEnabled()) {
    return
  }
  let url: URL
  try {
    url = new URL(input instanceof Request ? input.url : input)
  } catch {
    return
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return
  }
  writeAudit({ source, url: url.origin + url.pathname, at: Date.now() })
}

function diagnosticRequest(message: unknown): unknown {
  return message && typeof message === 'object' && 'request' in message
    ? message.request
    : undefined
}

export function installOutboundAudit(net?: Net, app?: App): void {
  if (!outboundAuditEnabled()) {
    return
  }
  app?.on('session-created', (session) => {
    session.webRequest.onSendHeaders({ urls: ['http://*/*', 'https://*/*'] }, (event) => {
      auditOutboundRequest('chromium', event.url)
    })
  })
  if (net) {
    const originalFetch = net.fetch.bind(net)
    net.fetch = (input, init) => {
      auditOutboundRequest('electron-net', input)
      return originalFetch(input, init)
    }
  }
  channel('http.client.request.start').subscribe((message) => {
    const request = diagnosticRequest(message)
    if (!(request instanceof ClientRequest)) {
      return
    }
    const hostHeader = request.getHeader('host')
    const host = typeof hostHeader === 'string' ? hostHeader : request.host
    const url = /^https?:\/\//i.test(request.path)
      ? request.path
      : `${request.protocol}//${host}${request.path}`
    auditOutboundRequest('node-http', url)
  })
  channel('undici:request:create').subscribe((message) => {
    const request = diagnosticRequest(message)
    if (
      request &&
      typeof request === 'object' &&
      'origin' in request &&
      typeof request.origin === 'string' &&
      'path' in request &&
      typeof request.path === 'string'
    ) {
      auditOutboundRequest('node-fetch', request.origin + request.path)
    }
  })
  writeAudit({ source: 'audit-ready', process: net ? 'main' : 'desktop-backend', at: Date.now() })
}
