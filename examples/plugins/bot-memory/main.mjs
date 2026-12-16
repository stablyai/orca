export default function activate(orca) {
  const notes = new Map()
  orca.memoryProviders.register({
    async beforeTurn({ botId }) {
      return notes.get(botId) ?? null
    },
    async afterTurn({ botId, text }) {
      if (text.startsWith('Remember: ')) {
        notes.set(botId, text.slice(10))
      }
    }
  })
}
