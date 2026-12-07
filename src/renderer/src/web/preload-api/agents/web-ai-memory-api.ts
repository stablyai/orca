import type { PreloadApi } from '../../../../../preload/api-types'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'

export function createWebAiMemoryApi(): PreloadApi['aiMemory'] {
  return {
    getBootstrapSnapshot: () => callRuntimeResult('aiMemory.getBootstrapSnapshot', {}),
    updateConfig: (patch) => callRuntimeResult('aiMemory.updateConfig', patch),
    getStatus: (input) => callRuntimeResult('aiMemory.getStatus', input ?? {}),
    listProjects: () => callRuntimeResult('aiMemory.listProjects', {}),
    createProject: (input) => callRuntimeResult('aiMemory.createProject', input),
    linkRepo: (input) => callRuntimeResult('aiMemory.linkRepo', input),
    unlinkRepo: (input) => callRuntimeResult('aiMemory.unlinkRepo', input),
    listPages: (input) => callRuntimeResult('aiMemory.listPages', input),
    readPage: (input) => callRuntimeResult('aiMemory.readPage', input),
    writePage: (input) => callRuntimeResult('aiMemory.writePage', input),
    deletePage: (input) => callRuntimeResult('aiMemory.deletePage', input),
    search: (input) => callRuntimeResult('aiMemory.search', input),
    exportMemory: (input) => callRuntimeResult('aiMemory.exportMemory', input),
    importMemory: (input) => callRuntimeResult('aiMemory.importMemory', input),
    runMaintenance: (input) => callRuntimeResult('aiMemory.runMaintenance', input),
    runSetup: (input) => callRuntimeResult('aiMemory.runSetup', input),
    pickPath: async () => null
  }
}
