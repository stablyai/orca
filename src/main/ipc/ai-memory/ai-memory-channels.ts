export const AI_MEMORY_IPC_CHANNELS = [
  'aiMemory:getBootstrapSnapshot',
  'aiMemory:updateConfig',
  'aiMemory:getStatus',
  'aiMemory:listProjects',
  'aiMemory:createProject',
  'aiMemory:linkRepo',
  'aiMemory:unlinkRepo',
  'aiMemory:listPages',
  'aiMemory:readPage',
  'aiMemory:writePage',
  'aiMemory:deletePage',
  'aiMemory:search',
  'aiMemory:exportMemory',
  'aiMemory:importMemory',
  'aiMemory:runMaintenance',
  'aiMemory:runSetup',
  'aiMemory:pickPath'
] as const
