import { createFunctionImplementation } from "@a2ui/web_core/v0_9";
import { OpenUrlApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { Linking } from "react-native";

const ALLOWED_URL_SCHEMES = new Set(["https:", "http:", "mailto:", "tel:"]);

export const OpenUrlImplementation = createFunctionImplementation(OpenUrlApi, (args, context) => {
  const url = args.url.trim();
  const scheme = getUrlScheme(url);

  if (!scheme || !ALLOWED_URL_SCHEMES.has(scheme)) {
    void context.surface?.dispatchError({
      code: "FUNCTION_REJECTED",
      message: `Blocked unsupported URL scheme for openUrl: ${scheme ?? "missing"}`,
      details: { url },
    });
    return;
  }

  void Linking.openURL(url).catch((error: unknown) => {
    void context.surface?.dispatchError({
      code: "FUNCTION_FAILED",
      message: error instanceof Error ? error.message : "Failed to open URL.",
      details: { url },
    });
  });
});

function getUrlScheme(url: string): string | undefined {
  const match = /^[a-z][a-z0-9+.-]*:/i.exec(url);
  return match?.[0].toLowerCase();
}
