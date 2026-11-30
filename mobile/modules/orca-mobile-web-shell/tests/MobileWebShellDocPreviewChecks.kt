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
  println("mobile web shell document preview checks OK")
}
