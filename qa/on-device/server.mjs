import { createServer } from 'node:http'
import { hostname } from 'node:os'
createServer((r, s) => { s.setHeader('content-type', 'text/html'); s.end(`<title>served-by-${process.platform}</title><h1>served by ${process.platform} ${hostname()}</h1>`) }).listen(0, '127.0.0.1', function () { console.log(this.address().port) })
