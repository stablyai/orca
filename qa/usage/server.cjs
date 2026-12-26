// Stand-in for the usage endpoint, inside a throwaway distro. Answers from answer.json, logs every request. Never forwards anything
const fs = require('node:fs'), https = require('node:https'), D = '/opt/qa-usage'
const s = https.createServer({ key: fs.readFileSync(D + '/key.pem'), cert: fs.readFileSync(D + '/cert.pem') }, (q, r) => {
  const usage = q.url.startsWith('/api/oauth/usage'), a = usage ? fs.readFileSync(D + '/answer.json', 'utf8') : '{}'
  if (q.url !== '/qa-proof') fs.appendFileSync(D + '/requests.log', JSON.stringify({ at: Date.now(), method: q.method, host: q.headers.host, url: q.url, agent: q.headers['user-agent'] ?? null, madeUpToken: q.headers.authorization === 'Bearer qa-made-up-token', weekly: usage ? JSON.parse(a).seven_day.utilization : null }) + '\n')
  r.writeHead(200, { 'content-type': 'application/json', 'x-qa-stand-in': 'yes' }); r.end(a)
})
s.on('tlsClientError', (e) => fs.appendFileSync(D + '/tls-errors.log', `${Date.now()} ${e.code}\n`)); s.listen(443, '127.0.0.2', () => fs.writeFileSync(D + '/up', String(Date.now())))
