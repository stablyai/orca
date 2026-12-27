import React from "react";
import { Text, View, useColorScheme } from "react-native";
import { SymbolView, type AndroidSymbol, type SFSymbol } from "expo-symbols";
import { useCSSVariable } from "uniwind";
import { createReactComponent } from "../../adapter";
import { IconApi } from "@a2ui/web_core/v0_9/basic_catalog";
import { useTextColor } from "../../context/TextColorContext";

type IconSymbol = {
  ios: SFSymbol;
  android: AndroidSymbol;
};

const ICON_MAP: Record<string, IconSymbol> = {
  add: { ios: "plus.circle", android: "add_circle" },
  arrowBack: { ios: "arrow.left", android: "arrow_back" },
  arrowForward: { ios: "arrow.right", android: "arrow_forward" },
  calendar: { ios: "calendar", android: "calendar_today" },
  cart: { ios: "cart", android: "shopping_cart" },
  check: { ios: "checkmark.circle", android: "check_circle" },
  checkmark: { ios: "checkmark", android: "check" },
  clock: { ios: "clock", android: "schedule" },
  close: { ios: "xmark", android: "close" },
  // The v0.9 basic catalog names this icon "delete".
  delete: { ios: "trash", android: "delete" },
  error: { ios: "exclamationmark.circle", android: "error" },
  favorite: { ios: "heart", android: "favorite" },
  heart: { ios: "heart", android: "favorite" },
  home: { ios: "house", android: "home" },
  info: { ios: "info.circle", android: "info" },
  mail: { ios: "envelope", android: "mail" },
  notifications: { ios: "bell", android: "notifications" },
  person: { ios: "person", android: "person" },
  phone: { ios: "phone", android: "phone" },
  search: { ios: "magnifyingglass", android: "search" },
  settings: { ios: "gear", android: "settings" },
  star: { ios: "star", android: "star" },
  warning: { ios: "exclamationmark.triangle", android: "warning" },
  weather: { ios: "sun.max", android: "wb_sunny" },
};

export const Icon = createReactComponent(IconApi, ({ props }) => {
  const name = props.name ?? "info";
  const textColor = useTextColor();
  const colorScheme = useColorScheme();
  const [lightMuted, darkMuted] = useCSSVariable([
    "--color-a2ui-text-muted",
    "--color-a2ui-dark-text-muted",
  ]);
  const color = textColor ?? String(colorScheme === "dark" ? darkMuted : lightMuted);

  const symbol = ICON_MAP[name];
  const size = 24;
  const fallback = (
    <Text
      className="text-xs font-semibold text-a2ui-text-muted dark:text-a2ui-dark-text-muted"
      selectable
    >
      ?
    </Text>
  );

  return (
    <View
      style={{
        width: size,
        height: size,
        alignItems: "center",
        justifyContent: "center",
      }}
      className="m-a2ui-leaf"
    >
      <SymbolView
        name={symbol ?? { ios: "questionmark.circle", android: "help" }}
        size={size}
        tintColor={color}
        fallback={fallback}
      />
    </View>
  );
});
