import { createPairedE2EEKemHostStore } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-kem-hosts'

const STORAGE_KEY = 'orca.web.e2eeKemHosts.v1'

export const WEB_E2EE_KEM_HOSTS = createPairedE2EEKemHostStore({
  load: () => {
    try {
      const parsed: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]')
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  },
  save: (hosts) => window.localStorage.setItem(STORAGE_KEY, JSON.stringify(hosts))
})
