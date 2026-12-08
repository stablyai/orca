// /livez: the supervisor runs. /readyz: healthy (standby or leader). /leaderz: this pod serves (leader, announced).
import { createServer } from 'node:http'

export function startHealthServer(port, isReady, isLeader) {
  const server = createServer(async (req, res) => {
    if (req.url === '/livez') {
      res.writeHead(200).end('ok\n')
      return
    }
    if (req.url === '/readyz' || req.url === '/leaderz') {
      const check = req.url === '/readyz' ? isReady : isLeader
      const verdict = await check().catch((error) => ({ ready: false, why: error.message }))
      res.writeHead(verdict.ready ? 200 : 503).end(`${verdict.why}\n`)
      return
    }
    res.writeHead(404).end()
  })
  server.listen(port, '0.0.0.0')
  return server
}
