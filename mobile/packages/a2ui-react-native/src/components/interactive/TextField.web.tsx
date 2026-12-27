// The web twin: the iOS text field is an @expo/ui native view the web build stubs to its
// children, which draws the label and no input. This one is a react-native TextInput, which
// react-native-web maps to a real one.
import { TextFieldApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React from "react";
import { Text, TextInput, useColorScheme, View } from "react-native";
import { useCSSVariable } from "uniwind";

import { createReactComponent } from "../../adapter";

export const TextField = createReactComponent(TextFieldApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const [lightMuted, darkMuted] = useCSSVariable([
    "--color-a2ui-text-muted",
    "--color-a2ui-dark-text-muted",
  ]);
  const [lightBorder, darkBorder] = useCSSVariable([
    "--color-a2ui-border",
    "--color-a2ui-dark-border",
  ]);
  const [lightSurface, darkSurface] = useCSSVariable([
    "--color-a2ui-surface",
    "--color-a2ui-dark-surface",
  ]);
  const value = props.value !== undefined && props.value !== null ? String(props.value) : "";
  const isLong = props.variant === "longText";
  const isPassword = props.variant === "obscured";
  const isNumber = props.variant === "number";
  const validationMessage = props.validationErrors?.[0];

  return (
    <View className="m-a2ui-leaf w-full gap-1">
      <TextInput
        value={value}
        placeholder={props.label}
        placeholderTextColor={String(colorScheme === "dark" ? darkMuted : lightMuted)}
        secureTextEntry={isPassword}
        multiline={isLong}
        keyboardType={isNumber ? "numeric" : "default"}
        onChangeText={(text) => props.setValue(text)}
        className="min-h-11 w-full rounded-lg border px-3 py-2 text-sm text-a2ui-text dark:text-a2ui-dark-text"
        style={{
          borderColor: String(colorScheme === "dark" ? darkBorder : lightBorder),
          backgroundColor: String(colorScheme === "dark" ? darkSurface : lightSurface),
        }}
      />
      {validationMessage ? (
        <Text className="text-xs text-a2ui-danger dark:text-a2ui-dark-danger">
          {validationMessage}
        </Text>
      ) : null}
    </View>
  );
});