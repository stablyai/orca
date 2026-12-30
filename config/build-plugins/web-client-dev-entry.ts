import type { Plugin } from 'vite'

/** Vite serves index.html, the Electron entry, at `/`; the built web client is served from web-index.html. */
export function createWebClientDevEntryPlugin(): Plugin {
  return {
    name: 'orca-web-client-dev-entry',
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const url = request.url ?? ''
        const pathname = url.split('?', 1)[0]
        if (
          (pathname !== '/' && pathname !== '/index.html') ||
          (request.method !== 'GET' && request.method !== 'HEAD')
        ) {
          next()
          return
        }
        response.statusCode = 302
        response.setHeader('Location', `/web-index.html${url.slice(pathname.length)}`)
        response.end()
      })
    }
  }
}
