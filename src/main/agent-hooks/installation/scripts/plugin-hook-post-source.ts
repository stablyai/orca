/** Agent plugin source. fetch() in Bun and Pi sends even 127.0.0.1, hook token included, through HTTP_PROXY; `agent: false` never does. */
export function getPluginHookPostSource(): string[] {
  return [
    'import { request as httpRequest } from "node:http";',
    '',
    'function postToOrca(url, { headers, body, signal }) {',
    '  return new Promise((resolve, reject) => {',
    '    const request = httpRequest(url, { method: "POST", headers, signal, agent: false }, (response) => {',
    '      const status = response.statusCode;',
    '      response.resume();',
    '      resolve({ ok: status >= 200 && status < 300, status, headers: new Map(Object.entries(response.headers)) });',
    '    });',
    '    request.on("error", reject);',
    '    request.end(body);',
    '  });',
    '}',
    ''
  ]
}
