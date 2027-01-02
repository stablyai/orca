/* Local stand-in for the report server: writes what the app would have sent. catch.mjs DIR (root, port 443). */
import fs from 'node:fs'
import https from 'node:https'
import zlib from 'node:zlib'
const dir = process.argv[2]
https
  .createServer(
    { key: fs.readFileSync(`${dir}/key.pem`), cert: fs.readFileSync(`${dir}/cert.pem`) },
    (q, a) => {
      const parts = []
      q.on('data', (c) => parts.push(c))
      q.on('end', () => {
        let b = Buffer.concat(parts)
        try {
          if (b[0] === 0x1f) {
            b = zlib.gunzipSync(b)
          }
          for (const e of JSON.parse(b.toString()).batch ?? []) {
            const props = { ...e.properties }
            delete props.install_id
            delete props.session_id
            fs.appendFileSync(
              `${dir}/reports.jsonl`,
              `${JSON.stringify({ at: e.timestamp, event: e.event, props })}\n`
            )
          }
        } catch (error) {
          fs.appendFileSync(
            `${dir}/reports.jsonl`,
            `${JSON.stringify({ bad: String(error), url: q.url, n: b.length })}\n`
          )
        }
        a.writeHead(200, { 'content-type': 'application/json' })
        a.end('{"status":1}')
      })
    }
  )
  .listen(443, '127.0.0.1')
