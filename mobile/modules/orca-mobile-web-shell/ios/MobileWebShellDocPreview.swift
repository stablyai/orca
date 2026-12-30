import WebKit

final class MobileWebShellDocPreview: NSObject, WKURLSchemeHandler {
  private struct Pending {
    let grantId: String
    let task: WKURLSchemeTask
    let timeout: DispatchWorkItem
  }

  weak var sink: MobileWebShellDocumentSink?
  private var shellOrigin: String?
  private var activeGrant: String?
  private var activeEntryPath: String?
  private var pending: [String: Pending] = [:]

  func reset(shellOrigin: String? = nil) {
    revokeAll()
    self.shellOrigin = shellOrigin
  }

  func revokeAll() {
    activeGrant = nil
    activeEntryPath = nil
    for id in Array(pending.keys) {
      cancel(id, notifyTask: true)
    }
  }

  func open(_ grantId: String, entry: String) -> String? {
    guard shellOrigin != nil, activeGrant == nil, MobileWebShellDocPreviewPolicy.isGrantId(grantId),
      let url = URL(string: "\(MobileWebShellDocPreviewPolicy.scheme)://\(grantId)/\(entry)"),
      let parts = MobileWebShellRequestParts(url: url), parts.query == nil, parts.fragment == nil,
      let target = MobileWebShellDocPreviewPolicy.target(url), target.grantId == grantId
    else { return nil }
    activeGrant = grantId
    activeEntryPath = target.path
    return url.absoluteString
  }

  func close(_ grantId: String) {
    if activeGrant == grantId { revokeAll() }
  }

  var entryPath: String? { activeEntryPath }

  func target(for url: URL?) -> (grantId: String, path: String)? {
    guard let url, let target = MobileWebShellDocPreviewPolicy.target(url), activeGrant == target.grantId
    else { return nil }
    return target
  }

  func grant(for url: URL?) -> String? {
    target(for: url)?.grantId
  }

  func isActiveEntry(_ url: URL?) -> Bool {
    guard let target = target(for: url), let activeEntryPath else { return false }
    return target.path.utf8.elementsEqual(activeEntryPath.utf8)
  }

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    let method = task.request.httpMethod ?? "GET"
    guard let sink, pending.count < 16, let url = task.request.url,
      let target = MobileWebShellDocPreviewPolicy.target(url, method: method), activeGrant == target.grantId
    else {
      task.didFailWithError(URLError(.resourceUnavailable))
      return
    }
    let id = UUID().uuidString
    let timeout = DispatchWorkItem { [weak self] in
      self?.cancel(id, notifyTask: true)
    }
    pending[id] = Pending(grantId: target.grantId, task: task, timeout: timeout)
    DispatchQueue.main.asyncAfter(deadline: .now() + 30, execute: timeout)
    var payload: [String: Any] = [
      "requestId": id, "grantId": target.grantId, "relativePath": target.path, "method": method
    ]
    if let range = task.request.value(forHTTPHeaderField: "Range") {
      payload["range"] = String(range.prefix(128))
    }
    sink.documentDocPreviewRequest(payload)
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
    if let id = pending.first(where: { ObjectIdentifier($0.value.task) == ObjectIdentifier(task) })?.key {
      cancel(id, notifyTask: false)
    }
  }

  private func cancel(_ id: String, notifyTask: Bool) {
    guard let request = pending.removeValue(forKey: id) else { return }
    request.timeout.cancel()
    if notifyTask { request.task.didFailWithError(URLError(.cancelled)) }
    sink?.documentDocPreviewRequest(["requestId": id, "cancelled": true])
  }

  func reply(_ id: String, status: Int, type: String, count: Double, range: String?, body: String) {
    guard let request = pending.removeValue(forKey: id) else { return }
    request.timeout.cancel()
    let task = request.task
    guard let url = task.request.url, let shellOrigin, [200, 206, 404, 416].contains(status),
      count.isFinite, count >= 0, count <= Double(Int.max / 2),
      let bytes = Data(base64Encoded: body)
    else {
      task.didFailWithError(URLError(.resourceUnavailable))
      return
    }
    var headers = MobileWebShellDocPreviewPolicy.headers(shellOrigin: shellOrigin, grantId: request.grantId)
    headers["Content-Type"] = type
    headers["Content-Length"] = String(Int(count))
    headers["Content-Range"] = range
    if type.hasPrefix("audio/") || type.hasPrefix("video/") || range != nil {
      headers["Accept-Ranges"] = "bytes"
    }
    guard let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)
    else {
      task.didFailWithError(URLError(.resourceUnavailable))
      return
    }
    task.didReceive(response)
    if !bytes.isEmpty { task.didReceive(bytes) }
    task.didFinish()
  }
}

let docPreviewLinkHandler = "orcaDocPreviewLink"
let docPreviewLinkWorld = WKContentWorld.world(name: "OrcaDocPreviewLink")

func makeDocPreviewScript() -> WKUserScript {
  WKUserScript(
    source: """
      if(location.protocol === 'orca-mobile-preview:'){
      (function(){
        if (document.contentType === 'text/html') parent.postMessage('orca-doc-preview-ready', '*');
        let distance=0;
        const send=(phase,touches,factor)=>{
          parent.postMessage({
            type:'orca-doc-preview-pinch',phase,factor,
            x:(touches[0].screenX+touches[1].screenX)/2
          },'*');
        };
        const span=(touches)=>Math.hypot(touches[0].screenX-touches[1].screenX,touches[0].screenY-touches[1].screenY);
        addEventListener('touchstart',(e)=>{
          if(!e.isTrusted||e.touches.length!==2)return;
          distance=span(e.touches);
          if(distance>0){e.preventDefault();send('start',e.touches,1)}
        },{capture:true,passive:false});
        addEventListener('touchmove',(e)=>{
          if(!e.isTrusted||e.touches.length!==2||!distance)return;
          e.preventDefault();
          send('move',e.touches,span(e.touches)/distance);
        },{capture:true,passive:false});
        for(const event of ['touchend','touchcancel']){
          addEventListener(event,(e)=>{if(e.isTrusted&&e.touches.length<2)distance=0},true);
        }
      })();
      }
      """,
    injectionTime: .atDocumentStart,
    forMainFrameOnly: false
  )
}

func makeDocPreviewLinkScript() -> WKUserScript {
  WKUserScript(
    source: """
      if (location.protocol === 'orca-mobile-preview:') {
        addEventListener('click', (event) => {
          if (!event.isTrusted || event.defaultPrevented) return;
          const link = event.composedPath().find((item) => item instanceof Element && item.matches('a[href],area[href]'));
          if (!link) return;
          const initialHref = link.getAttribute('href');
          if (initialHref !== null && !link.hasAttribute('download')) {
            try {
              const initialUrl = new URL(initialHref, document.baseURI);
              if (initialUrl.protocol === location.protocol && initialUrl.host === location.host) {
                link.setAttribute('target', '_self');
              }
            } catch {}
          }
          // Native navigation policy blocks the load while the page finishes handling the click.
          setTimeout(() => {
            if (event.defaultPrevented || link.hasAttribute('download')) return;
            const href = link.getAttribute('href');
            if (href === null) return;
            try {
              const url = new URL(href, document.baseURI);
              if (['http:', 'https:', 'mailto:'].includes(url.protocol)) {
                window.webkit.messageHandlers.\(docPreviewLinkHandler).postMessage(url.href);
              }
            } catch {}
          }, 0);
        }, true);
      }
      """,
    injectionTime: .atDocumentStart,
    forMainFrameOnly: false,
    in: docPreviewLinkWorld
  )
}
