declare module 'undici/lib/dispatcher/agent.js' {
  import type { Agent } from 'undici'
  const AgentCtor: typeof Agent
  export default AgentCtor
}
