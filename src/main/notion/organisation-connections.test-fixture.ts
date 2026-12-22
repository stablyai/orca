import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setAppEnvironment, type AppEnvironment } from '../../shared/app-lifecycle/app-environment'
import type { NotionTaskSource } from '../../shared/notion/notion-task-source'
import { setSecretStore } from '../../shared/secure-storage/secret-store'
import { setMainHttpClient } from '../network/http-client'

type Org = { name: string; engineUrl: string; engineTokenFile: string }

/** Two made-up organisations and a fake Notion where each token sees only its own workspace. */
export function createTwoOrganisationWorld(home: string) {
  const userData = join(home, 'user-data')
  setAppEnvironment({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only paths are read here.
    ...({} as AppEnvironment),
    getPath: () => userData
  })
  const flip = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte) => byte ^ 0x5a))
  const secrets = { opened: 0, failOpen: false }
  setSecretStore({
    isEncryptionAvailable: () => true,
    encryptString: (plain) => flip(Buffer.from(plain)),
    decryptString: (cipher) => {
      secrets.opened += 1
      if (secrets.failOpen) {
        throw new Error('locked')
      }
      return flip(cipher).toString()
    },
    describeProtectionGap: () => null
  })
  const requests: { token: string; method: string; path: string; body: unknown }[] = []
  setMainHttpClient({
    proxySession: () => null,
    async fetch(url, init) {
      const path = new URL(url).pathname
      const token = new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? ''
      const body = init?.body ? JSON.parse(String(init.body)) : undefined
      requests.push({ token, method: init?.method ?? 'GET', path, body })
      const workspace = token.replace('ntn_', '')
      const answer = (value: unknown, status = 200): Response =>
        new Response(JSON.stringify(value), { status })
      if (path === '/v1/users/me') {
        return answer({ id: `bot-${workspace}`, type: 'bot', bot: { workspace_name: workspace } })
      }
      if (path === `/v1/data_sources/ds-${workspace}/query`) {
        const title = { id: 'title', type: 'title', title: [{ plain_text: `${workspace} task` }] }
        return answer({ results: [{ id: `page-${workspace}`, properties: { title } }] })
      }
      if (path === `/v1/data_sources/ds-${workspace}`) {
        const options = [{ id: `done-${workspace}`, name: 'Done' }]
        return answer({
          properties: { Status: { id: 'st', name: 'Status', type: 'status', status: { options } } }
        })
      }
      return path === `/v1/pages/page-${workspace}` || path === '/v1/comments'
        ? answer({})
        : answer({ code: 'object_not_found' }, 404)
    }
  })
  return {
    requests,
    secrets,
    setOrganisations(organisations: Org[]): void {
      const path = join(userData, 'plugins-data', 'quibo.quibo-factory', 'settings.json')
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, JSON.stringify({ organisations: JSON.stringify(organisations) }))
    }
  }
}

export const ACME: Org = {
  name: 'Acme Robotics',
  engineUrl: 'http://127.0.0.1:7741',
  engineTokenFile: '/tokens/acme'
}
export const BIRCH: Org = {
  name: 'Birch Studio',
  engineUrl: 'http://127.0.0.1:7742',
  engineTokenFile: '/tokens/birch'
}

export const mappingFor = (workspace: string): NotionTaskSource => ({
  dataSourceId: `ds-${workspace}`,
  dataSourceName: `${workspace} board`,
  statusPropertyId: 'st',
  assigneePropertyId: null,
  priorityPropertyId: null,
  statusBuckets: { [`done-${workspace}`]: 'done' }
})
