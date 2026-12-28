// The web twin: the iOS toggle is an @expo/ui native view the web build stubs to its children,
// which draws the label and no switch. This one is a pressable track over the same chrome.
import { CheckBoxApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React from "react";
import {
  Pressable,
  Text,
  useColorScheme,
  View,
  type PressableProps
} from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

export const CheckBox = createReactComponent(CheckBoxApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightControlAccent, darkControlAccent] = useCSSVariable([
    "--color-a2ui-control-accent",
    "--color-a2ui-dark-control-accent",
  ]);
  const [lightTrack, darkTrack] = useCSSVariable([
    "--color-a2ui-border-strong",
    "--color-a2ui-dark-border-strong",
  ]);
  const isChecked = !!props.value;
  const validationMessage = props.validationErrors?.[0];
  const accentColor = String(
    colorScheme === "dark" ? darkControlAccent : lightControlAccent,
  );

  // RN-web handles Space activation only for button roles, so the control owns it. Enter stays
  // with RN-web's PressResponder: handling it here too would toggle twice.
  const onToggleKeyDown = (event: { key?: string; preventDefault: () => void }): void => {
    if (event.key === " ") {
      event.preventDefault();
      props.setValue(!isChecked);
    }
  };
  const controlA11y = { onKeyDown: onToggleKeyDown } as unknown as PressableProps;

  return (
    <View className="w-full gap-1">
      <Pressable
        onPress={() => props.setValue(!isChecked)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isChecked }}
        aria-checked={isChecked}
        {...controlA11y}
        className="min-h-11 w-full flex-row items-center justify-between"
      >
        {props.label ? (
          <Text className="text-sm text-a2ui-text dark:text-a2ui-dark-text">
            {props.label}
          </Text>
        ) : null}
        <View
          className="h-6 w-10 justify-center rounded-full px-0.5"
          style={{
            backgroundColor: isChecked
              ? accentColor
              : String(colorScheme === "dark" ? darkTrack : lightTrack),
          }}
        >
          <View
            className="h-5 w-5 rounded-full bg-white"
            style={{ alignSelf: isChecked ? "flex-end" : "flex-start" }}
          />
        </View>
      </Pressable>
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});