package expo.modules.orcamobilewebshell

// Compile with MobileWebShellOrigin.kt and MobileWebShellDocPreviewPolicy.kt using kotlinc -include-runtime.
fun main() {
  val grant = "0123456789abcdef0123456789abcdef"
  val origin = "https://$grant.orca-mobile-preview.invalid"
  check(docPreviewTarget("$origin/reports/Q4%20report.htm?rev=1#chart", "HEAD") ==
    DocPreviewTarget(grant, "reports/Q4 report.htm"))
  check(docPreviewTarget("$origin/%F0%9F%91%A9%E2%80%8D%F0%9F%92%BB.html", "GET") ==
    DocPreviewTarget(grant, "👩‍💻.html"))
  for (suffix in listOf("/../outside.js", "/%2e%2e/outside.js", "/dir%2f../outside.js",
    "/dir%5csecret.js", "/dir//script.js", "/C%3a/private.html", "/dir/%00.js", "/%FF.html")) {
    check(docPreviewTarget(origin + suffix, "GET") == null)
  }
  for (url in listOf("$origin:443/main.html", "$origin:/main.html",
    "https://x@$grant.orca-mobile-preview.invalid/main.html", "http://$grant.orca-mobile-preview.invalid/main.html",
    "https://not-a-grant.orca-mobile-preview.invalid/main.html")) {
    check(docPreviewTarget(url, "GET") == null)
  }
  check(docPreviewTarget("$origin/main.html", "POST") == null)
  val shellOrigin = "https://0123456789abcdef0123456789abcdef.orca-mobile-web.invalid"
  val headers = docPreviewHeaders(shellOrigin, grant)
  val csp = headers["Content-Security-Policy"] ?: error("missing CSP")
  check(csp.contains("sandbox allow-scripts"))
  check(csp.contains("default-src 'none'"))
  check(csp.contains("script-src $origin 'unsafe-inline'"))
  check(csp.contains("frame-src 'none'"))
  check(csp.contains("child-src 'none'"))
  check(csp.contains("base-uri $origin"))
  check(docPreviewIsDocumentRequest(mapOf("Sec-Fetch-Dest" to "iframe", "Sec-Fetch-Mode" to "navigate")))
  check(docPreviewIsDocumentRequest(mapOf("Accept" to "text/html,application/xhtml+xml")))
  check(!docPreviewIsDocumentRequest(mapOf("Sec-Fetch-Dest" to "script", "Accept" to "*/*")))
  check(!docPreviewIsDocumentRequest(mapOf("Sec-Fetch-Mode" to "cors", "Accept" to "text/html")))
  val entryTarget = docPreviewTarget("$origin/reports/index.html", "GET") ?: error("entry")
  val otherTarget = docPreviewTarget("$origin/reports/other.html", "GET") ?: error("other")
  check(entryTarget.path == "reports/index.html" && otherTarget.path != entryTarget.path)
  check(csp.contains("frame-ancestors $shellOrigin"))
  check(headers["Referrer-Policy"] == "no-referrer")
  check(headers["X-Content-Type-Options"] == "nosniff")
  println("mobile web shell document preview checks OK")
}
