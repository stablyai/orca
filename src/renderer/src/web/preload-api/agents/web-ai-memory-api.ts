import type { PreloadApi } from '../../../../../preload/api-types'
import { translate } from '@/i18n/i18n'

const desktopOnlyMessage = (): string =>
  translate('aiMemory.web.desktopOnly', 'Available in Orca desktop app.')

const unavailableError = (): Promise<never> => Promise.reject(new Error(desktopOnlyMessage()))

export function createWebAiMemoryApi(): PreloadApi['aiMemory'] {
  return {
    getBootstrapSnapshot: async () => ({
      config: {
        activeProviderId: 'akita-ai-memory',
        providers: {},
        projectLinks: {}
      },
      providers: [],
      status: {
        providerId: 'akita-ai-memory',
        providerName: 'AI Memory (Akita)',
        installed: false,
        running: false,
        error: desktopOnlyMessage()
      },
      projects: [],
      linkedRepos: []
    }),
    updateConfig: unavailableError,
    getStatus: async () => ({
      providerId: 'akita-ai-memory',
      providerName: 'AI Memory (Akita)',
      installed: false,
      running: false,
      error: desktopOnlyMessage()
    }),
    listProjects: async () => [],
    createProject: unavailableError,
    linkRepo: unavailableError,
    unlinkRepo: unavailableError,
    listPages: async () => [],
    readPage: unavailableError,
    writePage: unavailableError,
    deletePage: unavailableError,
    search: async () => [],
    exportMemory: unavailableError,
    importMemory: unavailableError,
    runMaintenance: unavailableError,
    pickPath: async () => null
  }
}
