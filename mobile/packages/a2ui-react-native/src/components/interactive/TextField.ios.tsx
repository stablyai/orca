import {
  Host,
  SecureField,
  Text,
  TextField as SwiftTextField,
  useNativeState,
  VStack,
} from "@expo/ui/swift-ui";
import { font, foregroundStyle, keyboardType, lineLimit } from "@expo/ui/swift-ui/modifiers";
import { TextFieldApi } from "@a2ui/web_core/v0_9/basic_catalog";
import React, { useEffect, useMemo } from "react";
import { useColorScheme } from "react-native";

import { createReactComponent } from "../../adapter";

export const TextField = createReactComponent(TextFieldApi, ({ props }) => {
  const colorScheme = useColorScheme();
  const value = props.value !== undefined && props.value !== null ? String(props.value) : "";
  const nativeValue = useNativeState(value);

  useEffect(() => {
    if (nativeValue.value !== value) {
      nativeValue.value = value;
    }
  }, [nativeValue, value]);

  const isLong = props.variant === "longText";
  const isPassword = props.variant === "obscured";
  const isNumber = props.variant === "number";
  const validationMessage = props.validationErrors?.[0];

  const modifiers = useMemo(() => {
    const out = [];
    if (isLong) {
      out.push(lineLimit(4, { reservesSpace: true }));
    }
    if (isNumber) {
      out.push(keyboardType("numeric"));
    }
    return out;
  }, [isLong, isNumber]);

  const handleTextChange = (text: string) => {
    props.setValue(text);
  };

  return (
    <Host
      matchContents={{ vertical: true }}
      colorScheme={colorScheme === "dark" ? "dark" : "light"}
      style={{ width: "100%" }}
    >
      <VStack alignment="leading" spacing={4}>
        {isPassword ? (
          <SecureField
            text={nativeValue}
            placeholder={props.label}
            onTextChange={handleTextChange}
            modifiers={modifiers}
          />
        ) : (
          <SwiftTextField
            text={nativeValue}
            placeholder={props.label}
            axis={isLong ? "vertical" : "horizontal"}
            onTextChange={handleTextChange}
            modifiers={modifiers}
          />
        )}
        {validationMessage ? (
          <Text modifiers={[foregroundStyle("#dc2626"), font({ size: 12 })]}>
            {validationMessage}
          </Text>
        ) : null}
      </VStack>
    </Host>
  );
});
